// 仅由部署脚本在已验证卷隔离的临时恢复项目中调用。正式服务没有此环境变量。
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { consume } from '../../apps/api/dist/modules/knowledge/tasks.js'
import { processIndex } from '../../apps/api/dist/modules/knowledge/indexer.js'
const db = new PrismaClient()
try {
  assert.match(process.env.HOS_RESTORE_PROJECT || '', /^hos-restore-[a-f0-9]{12}$/)
  const taskId = process.argv[2]
  if (!taskId) {
    const version = await db.knowledgeDocumentVersion.findFirst({
      where: { activeGeneration: { gt: 0 }, document: { deletedAt: null } },
      include: { document: { include: { base: true } } },
      orderBy: { id: 'asc' },
    })
    if (!version) console.log('empty')
    else {
      const latest = await db.knowledgeTask.aggregate({
        where: { indexVersionId: version.id },
        _max: { generation: true },
      })
      const generation = Math.max(latest._max.generation || 0, version.activeGeneration) + 1
      const task = await db.knowledgeTask.create({
        data: {
          kind: 'DOCUMENT_INDEX',
          targetId: version.id,
          indexVersionId: version.id,
          generation,
          dedupeKey: 'DOCUMENT_INDEX:' + version.id + ':' + generation,
          hospitalId: version.document.base.hospitalId,
        },
      })
      console.log(task.id)
    }
  } else {
    const task = await db.knowledgeTask.findUniqueOrThrow({ where: { id: taskId } })
    const run = () =>
      consume(db, task.id, async (_hospital, _kind, key, lease) =>
        processIndex(db, key, task.id, lease),
      )
    assert.ok(await run())
    assert.equal(await run(), false)
    const version = await db.knowledgeDocumentVersion.findUniqueOrThrow({
      where: { id: task.indexVersionId },
    })
    assert.equal(version.activeGeneration, task.generation)
    assert.ok(
      await db.knowledgeChunk.count({
        where: { versionId: version.id, generation: task.generation },
      }),
    )
    console.log('隔离恢复库索引换代与重复消费验证通过。')
  }
} catch {
  console.error('隔离恢复库索引重建失败')
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
