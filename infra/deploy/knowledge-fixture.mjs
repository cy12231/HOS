// 在随机演练项目中建立合成文档，避免空库恢复被误判为索引恢复成功。
import { PrismaClient } from '@prisma/client'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { putFiles, sum } from '../../apps/api/dist/modules/knowledge/files.js'
const db = new PrismaClient()
try {
  const project = process.env.HOS_DRILL_PROJECT
  assert.match(project || '', /^hos-drill-[a-f0-9]{16}$/)
  const name = '恢复演练-' + project
  if (process.argv[2] === 'verify') {
    for (let i = 0; i < 60; i++) {
      const row = await db.knowledgeDocumentVersion.findFirstOrThrow({
        where: { document: { base: { name } } },
        include: { indexTasks: true, chunks: true },
      })
      if (row.indexTasks[0]?.status === 'SUCCEEDED') {
        assert.equal(row.activeGeneration, 1)
        assert.equal(row.chunks.length, 1)
        assert.equal(row.chunks[0].text, '知识库恢复演练')
        break
      }
      assert.ok(i < 59)
      await delay(1000)
    }
  } else {
    assert.equal(await db.knowledgeBase.count(), 0)
    const { id: hospitalId } = await db.hospital.findFirstOrThrow()
    const { id: createdBy } = await db.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN' } })
    const { id: baseId } = await db.knowledgeBase.create({
      data: { hospitalId, createdBy, name, normalizedName: name, type: 'HOSPITAL' },
    })
    const { id: categoryId } = await db.knowledgeCategory.create({ data: { baseId, name: '演练' } })
    const { id: documentId } = await db.knowledgeDocument.create({
      data: { baseId, createdBy, categoryId, title: name },
    })
    const id = randomUUID(),
      objectKey = [hospitalId, 'documents', baseId, documentId, id].join('/')
    const data = Buffer.from('知识库恢复演练')
    await putFiles(db, objectKey, data, data)
    await db.knowledgeDocumentVersion.create({
      data: {
        id,
        documentId,
        createdBy,
        revision: 1,
        objectKey,
        mime: 'text/plain',
        extension: 'txt',
        bytes: data.length,
        sha256: sum(data),
        previewHash: sum(data),
      },
    })
    await db.knowledgeTask.create({
      data: {
        kind: 'DOCUMENT_INDEX',
        targetId: id,
        hospitalId,
        indexVersionId: id,
        dedupeKey: 'DOCUMENT_INDEX:' + id + ':1',
      },
    })
  }
} catch {
  console.error('隔离演练的知识文档存储或队列处理失败')
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
