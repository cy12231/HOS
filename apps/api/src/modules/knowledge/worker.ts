import { PrismaClient } from '@prisma/client'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { ensurePrivate, knowledgeStorage } from './storage'
import { knowledgeQueue } from './tasks'

async function run() {
  if (process.env.KNOWLEDGE_ENABLED !== '1' || process.env.HOS_LOCAL_DEMO === '1') {
    console.log('知识库未启用或处于本地演示模式，跳过后台任务。')
    return
  }
  const db = new PrismaClient()
  let jobs: ReturnType<typeof knowledgeQueue> | undefined
  const stop = new AbortController()
  for (const event of ['SIGTERM', 'SIGINT'] as const) process.once(event, () => stop.abort())
  try {
    await db.knowledgeTask.findFirst({ select: { id: true } })
    jobs = knowledgeQueue(db)
    while (!stop.signal.aborted) {
      try {
        await Promise.all([
          jobs.queue.getWaitingCount(),
          ensurePrivate(knowledgeStorage(process.env)),
        ])
        await jobs.dispatch()
        await writeFile(join(tmpdir(), 'hos-knowledge-ready'), String(Date.now()))
      } catch {
        console.error('知识库任务扫描失败，稍后自动重试')
      }
      await delay(5000, undefined, { signal: stop.signal }).catch(() => {})
    }
  } finally {
    try {
      await jobs?.close()
    } finally {
      await db.$disconnect()
    }
  }
}
run().catch(() => {
  console.error('知识库后台任务启动失败，请检查连接配置')
  process.exitCode = 1
})
