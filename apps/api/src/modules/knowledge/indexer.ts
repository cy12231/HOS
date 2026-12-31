import type { PrismaClient } from '@prisma/client'
import { recordUsage } from './usage'
import { demo, Problem } from '../operations/access'
import { inspect, type Upload } from './files'
import { readFile, sum } from './files'

const chunkLimit = 1200
const overlap = 120

type Db = PrismaClient

function splitText(text: string) {
  const clean = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+\n/g, '\n')
    .trim()
  const blocks = clean
    .split(/\n{2,}/)
    .map((value) => value.trim())
    .filter(Boolean)
  const rows: { text: string; heading: string; pageNo: number | null; start: number }[] = []
  let heading = '正文'
  let cursor = 0
  for (const block of blocks) {
    const title = block.match(/^#{1,6}\s+(.+)$/m)
    if (title) heading = title[1]!.trim().slice(0, 160)
    const page = Number(block.match(/【HOS页码:(\d+)】/)?.[1] ?? 0) || null
    const value = block.replace(/【HOS页码:\d+】/g, '').trim()
    let offset = 0
    while (offset < value.length) {
      const end = Math.min(value.length, offset + chunkLimit)
      const part = value.slice(offset, end).trim()
      if (part) rows.push({ text: part, heading, pageNo: page, start: cursor + offset })
      if (end === value.length) break
      offset = Math.max(offset + 1, end - overlap)
    }
    cursor += block.length + 2
  }
  return rows.slice(0, 20000)
}

function keywords(text: string) {
  return Array.from(
    new Set(text.toLowerCase().match(/[\p{Script=Han}]{2,}|[a-z0-9][a-z0-9_-]{2,}/giu) ?? []),
  )
    .slice(0, 80)
    .join(' ')
}

function vector(text: string) {
  const result = [0, 0, 0]
  for (const char of text) {
    const index = char.codePointAt(0)! % 3
    result[index] = result[index]! + 1
  }
  const length = Math.hypot(...result) || 1
  return result.map((value) => (value / length).toFixed(8))
}

export async function processIndex(db: Db, dedupeKey: string, taskId: string, lease?: Date) {
  const versionId = dedupeKey.split(':')[1]
  if (!versionId) throw new Problem('索引任务缺少文档版本', 400)
  const version = await db.knowledgeDocumentVersion.findUnique({
    where: { id: versionId },
    include: { document: { include: { base: true } } },
  })
  if (!version) throw new Problem('文档版本不存在', 404)
  const original = await readFile(db, version.objectKey, version.sha256)
  const file: Upload = {
    buffer: original,
    originalname: 'document.' + version.extension,
    mimetype: version.mime,
  }
  const extracted = await inspect(file, version.extension, 10_000_000, true)
  if (!extracted.toString('utf8').trim()) throw new Problem('未提取到可索引的文字', 400)
  const parts = splitText(extracted.toString('utf8'))
  if (!parts.length) throw new Problem('文档没有可用片段', 400)
  const vectorEnabled = process.env.KNOWLEDGE_VECTOR_ENABLED === '1' && !demo
  await db.$transaction(
    async (tx) => {
      const task = await tx.knowledgeTask.findUnique({ where: { id: taskId } })
      if (
        !task ||
        task.indexVersionId !== versionId ||
        task.status !== 'RUNNING' ||
        !task.leaseUntil ||
        (lease && +lease !== +task.leaseUntil)
      )
        throw new Problem('索引任务已失效', 409)
      if (version.activeGeneration >= task.generation) return
      if (!version.activeGeneration)
        await tx.knowledgeDocumentVersion.update({
          where: { id: versionId },
          data: { processState: 'INDEXING' },
        })

      const model = vectorEnabled
        ? await tx.knowledgeModelConfig.upsert({
            where: {
              hospitalId_purpose_provider_model_revision: {
                hospitalId: version.document.base.hospitalId,
                purpose: 'EMBEDDING',
                provider: 'local',
                model: 'hos-hash',
                revision: '1',
              },
            },
            update: {},
            create: {
              hospitalId: version.document.base.hospitalId,
              provider: 'local',
              model: 'hos-hash',
              revision: '1',
              dimensions: 3,
              enabled: true,
              outboundPolicy: 'DENY',
            },
          })
        : null
      const config =
        model?.enabled &&
        model.dimensions === 3 &&
        Array.isArray(model.baseIds) &&
        (!model.baseIds.length || model.baseIds.includes(version.document.baseId))
          ? model
          : null
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!
        const chunk = await tx.knowledgeChunk.create({
          data: {
            versionId,
            generation: task.generation,
            ordinal: i,
            heading: part.heading,
            pageNo: part.pageNo,
            startOffset: part.start,
            endOffset: part.start + part.text.length,
            text: part.text,
            keywords: keywords(part.text),
            checksum: sum(Buffer.from(part.text)),
          },
        })
        if (config) {
          const start = Date.now()
          const values = vector(part.text).join(',')
          await recordUsage(tx, version.document.base, [version.document.baseId], start, {
            purpose: 'EMBEDDING',
            result: 'SUCCESS',
            model: config.model,
            priceRevision: 'local-free-v1',
            costMicros: 0n,
          })
          await tx.knowledgeEmbedding.create({
            data: { chunkId: chunk.id, modelRevision: config.id, dimensions: config.dimensions },
          })
          await tx.$executeRawUnsafe(
            'UPDATE knowledge_embeddings SET embedding=$1::vector WHERE "chunkId"=$2 AND "modelRevision"=$3',
            '[' + values + ']',
            chunk.id,
            config.id,
          )
        }
      }
      const activated = await tx.knowledgeDocumentVersion.updateMany({
        where: { id: versionId, activeGeneration: { lt: task.generation } },
        data: { processState: 'READY', activeGeneration: task.generation },
      })
      const claimed = await tx.knowledgeTask.updateMany({
        where: {
          id: taskId,
          status: 'RUNNING',
          attempts: task.attempts,
          leaseUntil: { equals: task.leaseUntil, gt: new Date() },
        },
        data: { mode: config ? 'VECTOR' : 'KEYWORD', progress: 100 },
      })
      if (!claimed.count || !activated.count) throw new Problem('索引任务已失效', 409)
    },
    { timeout: 50000 },
  )
}
