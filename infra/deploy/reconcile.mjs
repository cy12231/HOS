import { PrismaClient } from '@prisma/client'
import { storage, download } from '../../apps/api/dist/modules/operations/attachments.js'
import { readFile } from '../../apps/api/dist/modules/knowledge/files.js'
import { createHash } from 'node:crypto'
import { businessState } from './business-state.mjs'
const db = new PrismaClient()
async function knowledgeState() {
  const [bad] = await db.$queryRaw`
    SELECT EXISTS(SELECT FROM knowledge_documents d LEFT JOIN knowledge_document_versions v ON d."currentVersionId"=v.id
      WHERE d."currentVersionId" IS NOT NULL AND (v.id IS NULL OR v."documentId"<>d.id OR v."reviewState"<>'PUBLISHED'
        OR NOT EXISTS (SELECT FROM knowledge_chunks c WHERE c."versionId"=v.id AND c.generation=v."activeGeneration")))
      OR EXISTS(SELECT FROM knowledge_citations c LEFT JOIN knowledge_chunks k ON c."chunkId"=k.id
        WHERE k.id IS NULL OR k."versionId"<>c."versionId" OR k.generation<>c.generation) AS invalid`
  if (bad.invalid) throw Error('发布指针或引用不一致')
  const digest = createHash('sha256')
  let cursor,
    versions = 0
  for (;;) {
    const rows = await db.knowledgeDocumentVersion.findMany({
      select: { id: true, objectKey: true, sha256: true, previewHash: true },
      orderBy: { id: 'asc' },
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    if (!rows.length) break
    for (const row of rows) {
      await readFile(db, row.objectKey, row.sha256)
      await readFile(db, row.objectKey + '.txt', row.previewHash)
      digest.update(row.id + row.sha256 + row.previewHash)
      cursor = row.id
      versions++
    }
  }
  return { versions, digest: digest.digest('hex') }
}
async function reconcile() {
  const { client, bucket } = storage()
  if (!(await client.bucketExists(bucket))) throw new Error('存储桶不存在')
  try {
    await client.getBucketPolicy(bucket)
    throw new Error('存储桶非私有')
  } catch (e) {
    if (e.code !== 'NoSuchBucketPolicy') throw e
  }
  const digest = createHash('sha256')
  let cursor,
    count = 0
  for (;;) {
    const rows = await db.reportAttachment.findMany({
      orderBy: { id: 'asc' },
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    if (!rows.length) break
    for (const file of rows) {
      await download(file)
      digest.update(file.id + file.sha256)
      cursor = file.id
      count++
    }
  }
  console.log(
    JSON.stringify({
      knowledge: await knowledgeState(),
      attachments: count,
      digest: digest.digest('hex'),
      business: await businessState(db),
      audits: await db.audit.count(),
      bills: await db.bill.groupBy({
        by: ['status'],
        orderBy: { status: 'asc' },
        _count: true,
        _sum: { amount: true },
      }),
      payments: await db.payment.groupBy({
        by: ['channel'],
        orderBy: { channel: 'asc' },
        _count: true,
        _sum: { amount: true },
      }),
      refunds: await db.refund.groupBy({
        by: ['status'],
        orderBy: { status: 'asc' },
        _count: true,
        _sum: { amount: true },
      }),
    }),
  )
}
try {
  if (process.argv[2] === '--baseline') console.log(JSON.stringify(await businessState(db, true)))
  else await reconcile()
} catch {
  console.error('私有存储、报告附件、知识文档、索引引用或账务核对失败')
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
