import { Client } from 'minio'
import { randomUUID } from 'node:crypto'

export function knowledgeStorage(env = process.env) {
  const url = new URL(env.MINIO_ENDPOINT!)
  const bucket = env.KNOWLEDGE_BUCKET ?? 'hos-knowledge'
  if (!/^hos-knowledge(?:-[a-z0-9]{1,40})?$/.test(bucket) || bucket === env.MINIO_BUCKET)
    throw new Error('请为知识库配置独立的私有存储桶')
  const local = env.NODE_ENV !== 'production'
  if (!local && (!env.KNOWLEDGE_ACCESS_KEY || !env.KNOWLEDGE_SECRET_KEY))
    throw new Error('缺少知识库存储凭证')
  const client = new Client({
    endPoint: url.hostname,
    port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
    useSSL: url.protocol === 'https:',
    accessKey: env.KNOWLEDGE_ACCESS_KEY ?? (local ? env.MINIO_ROOT_USER : '')!,
    secretKey: env.KNOWLEDGE_SECRET_KEY ?? (local ? env.MINIO_ROOT_PASSWORD : '')!,
  })
  return { client, bucket }
}

export async function ensurePrivate(store: ReturnType<typeof knowledgeStorage>) {
  try {
    await store.client.getBucketPolicy(store.bucket)
  } catch (e) {
    if ((e as { code?: string }).code === 'NoSuchBucketPolicy') return
    throw new Error('无法确认知识库存储桶访问策略')
  }
  throw new Error('知识库不允许匿名访问策略')
}

// 仅处理合成探针，不接受外部对象键或用户文件。
export async function probeStorage(store: ReturnType<typeof knowledgeStorage>, hospitalId: string) {
  await ensurePrivate(store)
  const { client, bucket } = store
  const key = hospitalId + '/probes/' + randomUUID()
  const value = Buffer.from(randomUUID())
  await client.putObject(bucket, key, value, value.length)
  try {
    const bytes: Buffer[] = []
    for await (const chunk of await client.getObject(bucket, key)) bytes.push(chunk)
    if (!Buffer.concat(bytes).equals(value)) throw new Error('知识库对象校验失败')
  } finally {
    await client.removeObject(bucket, key)
  }
}
