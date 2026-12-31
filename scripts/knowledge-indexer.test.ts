import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('8.4 · 长文解析、片段定位、关键词索引与独立批次重建', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  delete process.env.KNOWLEDGE_VECTOR_ENABLED
  const { db, session } = await testHospital(t)
  const { processIndex } = await import('../apps/api/src/modules/knowledge/indexer')
  const { consume } = await import('../apps/api/src/modules/knowledge/tasks')
  const admin = await session('10001'),
    doctor = await session('10021')
  const base = await admin('/knowledge/bases', 'POST', {
    name: '索引验收库',
    type: 'PATIENT_SERVICE',
  })
  const route = '/knowledge/bases/' + base.id
  const category = await admin(route + '/categories', 'POST', {
    name: '院内规范',
    expectedVersion: 1,
  })
  await admin(route + '/permissions', 'PUT', {
    expectedVersion: 2,
    rules: [
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'READ', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'CONTRIBUTE', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'DOWNLOAD', effect: 'ALLOW' },
    ],
  })
  await admin(route + '/status', 'POST', { expectedVersion: 3, active: true })
  const body = new FormData()
  const longText = Array.from(
    { length: 240 },
    (_, i) => `# 第${i + 1}章\n心内科导诊流程与收费窗口操作规范 ${'医院服务流程 '.repeat(150)}`,
  ).join('\n\n')
  body.set('file', new Blob([longText]), 'guide.txt')
  body.set('title', '长篇导诊规范')
  body.set('categoryId', category.itemId)
  const uploaded = await doctor(route + '/documents', 'POST', body)
  const task = await db.knowledgeTask.findUniqueOrThrow({ where: { id: uploaded.taskId } })
  await consume(db, task.id, async () => processIndex(db, task.dedupeKey, task.id))
  const version = await db.knowledgeDocumentVersion.findUniqueOrThrow({
    where: { id: uploaded.versionId },
  })
  assert.equal(version.processState, 'READY')
  assert.equal(version.activeGeneration, 1)
  assert.ok(
    (await db.knowledgeChunk.count({ where: { versionId: version.id, generation: 1 } })) > 100,
  )
  assert.equal(
    (await db.knowledgeTask.findUniqueOrThrow({ where: { id: task.id } })).mode,
    'KEYWORD',
  )
  assert.equal((await admin('/knowledge/tasks/' + task.id)).status, 'SUCCEEDED')
  const chunks = await db.knowledgeChunk.findMany({
    where: { versionId: version.id },
    orderBy: { ordinal: 'asc' },
    take: 1,
  })
  assert.match(chunks[0]!.keywords, /医院服务流程|心内科/)
  const rebuild = await doctor('/knowledge/versions/' + version.id + '/reindex', 'POST', {
    expectedVersion: 1,
  })
  const rebuildTask = await db.knowledgeTask.findUniqueOrThrow({ where: { id: rebuild.taskId } })
  assert.equal(rebuild.generation, 2)
  await consume(db, rebuildTask.id, async () =>
    processIndex(db, rebuildTask.dedupeKey, rebuildTask.id),
  )
  const refreshed = await db.knowledgeDocumentVersion.findUniqueOrThrow({
    where: { id: version.id },
  })
  assert.equal(refreshed.activeGeneration, 2)
  assert.ok(
    (await db.knowledgeChunk.count({ where: { versionId: version.id, generation: 2 } })) > 100,
  )
  assert.equal(
    await db.knowledgeChunk.count({ where: { versionId: version.id, generation: 1 } }),
    await db.knowledgeChunk.count({ where: { versionId: version.id, generation: 2 } }),
  )
  await db.knowledgeTask.update({
    where: { id: rebuildTask.id },
    data: { status: 'FAILED', errorCode: 'INDEX_FAILED' },
  })
  assert.equal(
    (await admin('/knowledge/tasks/' + rebuildTask.id + '/retry', 'POST', {})).status,
    'PENDING',
  )
  assert.notEqual(randomUUID(), task.id)
})
