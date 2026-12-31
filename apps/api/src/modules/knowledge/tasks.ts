import { createHash } from 'node:crypto'
import { Queue, Worker } from 'bullmq'
import type { Prisma, PrismaClient } from '@prisma/client'
import { knowledgeStorage, probeStorage, ensurePrivate } from './storage'
import { processIndex } from './indexer'

const limit = 3
const due = (now: Date): Prisma.KnowledgeTaskWhereInput => ({
  kind: { in: ['STORAGE_PROBE', 'FILE_CLEANUP', 'DOCUMENT_INDEX'] },
  OR: [
    { status: 'PENDING', nextRunAt: { lte: now } },
    { status: 'RUNNING', leaseUntil: { lte: now } },
  ],
})

export async function scheduleProbe(
  db: Prisma.TransactionClient,
  hospitalId: string,
  targetId: string,
) {
  const dedupeKey = 'STORAGE_PROBE:' + hospitalId + ':' + targetId
  return db.knowledgeTask.upsert({
    where: { dedupeKey },
    update: {},
    create: { hospitalId, targetId, kind: 'STORAGE_PROBE', dedupeKey },
  })
}

// attempts 同时作为租约序号，过期消费者不能覆盖后续执行结果。
export async function consume(
  db: PrismaClient,
  id: string,
  work: (hospitalId: string, kind: string, key: string, lease: Date) => Promise<void>,
) {
  if (!id) return false
  const now = new Date()
  const task = await db.knowledgeTask.findUnique({ where: { id } })
  if (!task || !['STORAGE_PROBE', 'FILE_CLEANUP', 'DOCUMENT_INDEX'].includes(task.kind))
    return false
  const where = { ...due(now), id, attempts: task.attempts }
  if (task.attempts >= limit) {
    await db.knowledgeTask.updateMany({
      where,
      data: { status: 'FAILED', leaseUntil: null, errorCode: 'LEASE_EXPIRED' },
    })
    return false
  }
  const attempts = task.attempts + 1
  const lease = new Date(+now + 60000)
  const claim = await db.knowledgeTask.updateMany({
    where,
    data: {
      status: 'RUNNING',
      attempts,
      progress: 1,
      errorCode: null,
      leaseUntil: lease,
    },
  })
  if (!claim.count) return false
  let ok = false
  try {
    await work(task.hospitalId, task.kind, task.dedupeKey, lease)
    ok = true
  } catch {
    /* 只记录稳定的错误码，避免将存储请求或签名写入数据库。 */
  }
  const result = await db.knowledgeTask.updateMany({
    where: { id, attempts, status: 'RUNNING', leaseUntil: { equals: lease, gt: new Date() } },
    data: ok
      ? { status: 'SUCCEEDED', progress: 100, leaseUntil: null }
      : {
          status: attempts >= limit ? 'FAILED' : 'PENDING',
          progress: 0,
          nextRunAt: new Date(Date.now() + 1000 * 2 ** attempts),
          leaseUntil: null,
          errorCode: task.kind === 'DOCUMENT_INDEX' ? 'INDEX_FAILED' : 'STORAGE_FAILED',
        },
  })
  if (
    !ok &&
    result.count &&
    attempts >= limit &&
    task.kind === 'DOCUMENT_INDEX' &&
    task.indexVersionId
  )
    await db.knowledgeDocumentVersion.updateMany({
      where: { id: task.indexVersionId, activeGeneration: 0 },
      data: { processState: 'FAILED' },
    })
  return ok && result.count === 1
}

export function knowledgeQueue(db: PrismaClient, env = process.env) {
  const source = new URL(env.DATABASE_URL!)
  const scope = createHash('sha256')
    .update(source.pathname + '?' + (source.searchParams.get('schema') ?? 'public'))
    .digest('hex')
    .slice(0, 16)
  const prefix = 'hos:knowledge:' + scope
  const url = new URL(env.REDIS_URL!)
  if (!['redis:', 'rediss:'].includes(url.protocol)) throw new Error('知识库队列地址无效')
  const connection = {
    host: url.hostname,
    port: Number(url.port || 6379),
    db: Number(url.pathname.slice(1) || 0),
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  }
  const store = knowledgeStorage(env)
  const queue = new Queue('tasks', {
    prefix,
    connection: { ...connection, maxRetriesPerRequest: 1 },
  })
  const report = () => console.error('知识库队列连接异常，请检查 Redis')
  queue.on('error', report)
  const worker = new Worker(
    'tasks',
    async (job) => {
      if (
        !['STORAGE_PROBE', 'FILE_CLEANUP', 'DOCUMENT_INDEX'].includes(job.name) ||
        typeof job.data?.id !== 'string'
      )
        throw new Error('任务类型无效')
      return consume(db, job.data.id, async (hospital, kind, dedupeKey, lease) => {
        if (kind === 'STORAGE_PROBE') return probeStorage(store, hospital)
        if (kind === 'DOCUMENT_INDEX') return processIndex(db, dedupeKey, job.data.id, lease)
        const key = dedupeKey.slice('FILE_CLEANUP:'.length)
        if (
          !key.startsWith(hospital + '/documents/') ||
          !/^[-a-f0-9]{36}\/documents(?:\/[-a-f0-9]{36}){3}$/.test(key)
        )
          throw new Error('清理路径无效')
        await ensurePrivate(store)
        await store.client.removeObject(store.bucket, key)
        await store.client.removeObject(store.bucket, key + '.txt')
      })
    },
    { prefix, connection, concurrency: 2 },
  )
  worker.on('error', report)
  // 任务表是可靠来源。Redis 丢失、投递失败或进程中断后重新扫描并补投。
  async function dispatch() {
    const tasks = await db.knowledgeTask.findMany({
      where: due(new Date()),
      orderBy: { nextRunAt: 'asc' },
      take: 50,
    })
    for (const t of tasks)
      await queue.add(
        t.kind,
        { id: t.id },
        {
          jobId: t.id + '-' + t.attempts,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
    return tasks.length
  }
  return {
    dispatch,
    queue,
    async close() {
      await worker.close()
      await queue.close()
    },
  }
}
