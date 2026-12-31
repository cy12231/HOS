import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { check, demo, Problem, type Tx } from '../operations/access'
import { ensurePrivate, knowledgeStorage } from './storage'

export const maxSize = 20 * 1024 * 1024
export const sum = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const formats: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
}
export type Upload = { buffer: Buffer; originalname: string; mimetype: string }
export function verifyFile(file: Upload) {
  check(file?.buffer?.length, 400, '请选择非空文件')
  check(file.buffer.length <= maxSize, 413, '文档超过 20 兆字节')
  const ext = file.originalname.toLowerCase().match(/\.(pdf|docx|md|txt)$/)?.[1]
  check(ext, 400, '仅支持 PDF、DOCX、TXT 和 Markdown 文档')
  const mime = formats[ext]!
  check(
    file.mimetype === mime ||
      file.mimetype === 'application/octet-stream' ||
      (ext === 'md' && ['text/plain', 'text/x-markdown'].includes(file.mimetype)),
    400,
    '文件类型与扩展名不一致',
  )
  return { mime, extension: ext, bytes: file.buffer.length, sha256: sum(file.buffer) }
}

let running = 0
export async function inspect(file: Upload, ext: string, previewLimit = 200000, locator = false) {
  check(running < 3, 429, '当前正在校验其他文档，请稍后重试')
  running++
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const worker = new Worker(join(__dirname, 'inspect.cjs'), {
        workerData: { buffer: file.buffer, ext, previewLimit, locator },
        execArgv: [],
        env: {},
        resourceLimits: { maxOldGenerationSizeMb: 192 },
      })
      const finish = () => {
        clearTimeout(timer)
        void worker.terminate()
      }
      const timer = setTimeout(() => {
        finish()
        reject(new Problem('文件校验超时，请拆分后重试', 400))
      }, 20000)
      worker.once('message', ({ text, error }) => {
        finish()
        if (error) reject(new Problem(error, 400))
        else resolve(Buffer.from(text))
      })
      worker.once('error', () => {
        finish()
        reject(new Problem('文件校验失败，请检查内容及格式', 400))
      })
    })
  } finally {
    running--
  }
}
export async function privateStore() {
  const store = knowledgeStorage()
  await ensurePrivate(store)
  return store
}
const unavailable = () => new Problem('知识文档存储不可用，请检查私有存储桶与访问凭证', 503)
export async function putFiles(tx: Tx, key: string, original: Buffer, preview: Buffer) {
  if (demo) {
    for (const [path, content] of [
      [key, original],
      [key + '.txt', preview],
    ] as const)
      await tx.$executeRaw`INSERT INTO knowledge_demo_objects(key,content) VALUES (${path},${content})`
    return
  }
  try {
    const { client, bucket } = await privateStore()
    await client.putObject(bucket, key, original, original.length)
    await client.putObject(bucket, key + '.txt', preview, preview.length)
  } catch {
    throw unavailable()
  }
}
export async function readFile(tx: Tx, key: string, hash: string) {
  let buffer: Buffer
  if (demo) {
    const [item] = await tx.$queryRaw<
      { content: Uint8Array }[]
    >`SELECT content FROM knowledge_demo_objects WHERE key=${key}`
    if (!item) throw unavailable()
    buffer = Buffer.from(item.content)
  } else
    try {
      const { client, bucket } = await privateStore()
      const stream = await client.getObject(bucket, key)
      let length = 0
      const parts: Buffer[] = []
      for await (const piece of stream) {
        length += piece.length
        if (length > maxSize) throw unavailable()
        parts.push(piece)
      }
      buffer = Buffer.concat(parts)
    } catch {
      throw unavailable()
    }
  check(sum(buffer) === hash, 503, '文件校验失败，已停止读取')
  return buffer
}
