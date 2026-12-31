import test from 'node:test'
import assert from 'node:assert/strict'
import { testHospital } from './test-hospital'

test('8.8 业务知识联动按角色返回只读结果并隔离业务类型', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  const { db, session } = await testHospital(t)
  const { processIndex } = await import('../apps/api/src/modules/knowledge/indexer')
  const { consume } = await import('../apps/api/src/modules/knowledge/tasks')
  const admin = await session('10001')
  const doctor = await session('10021')
  const medical = await admin('/knowledge/bases', 'POST', {
    name: '医疗业务联动测试',
    type: 'MEDICAL',
  })
  const billing = await admin('/knowledge/bases', 'POST', {
    name: '收费业务联动测试',
    type: 'BILLING',
  })
  for (const base of [medical, billing]) {
    const route = '/knowledge/bases/' + base.id
    const category = await admin(route + '/categories', 'POST', {
      name: '业务规则',
      expectedVersion: 1,
    })
    await admin(route + '/permissions', 'PUT', {
      expectedVersion: 2,
      rules: [
        { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'READ', effect: 'ALLOW' },
        { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'ASK', effect: 'ALLOW' },
        { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'CONTRIBUTE', effect: 'ALLOW' },
      ],
    })
    await admin(route + '/status', 'POST', { expectedVersion: 3, active: true })
    const form = new FormData()
    form.set('file', new Blob(['门诊接诊前应核对患者挂号信息与就诊科室。']), 'lookup.txt')
    form.set('title', '业务联动规则')
    form.set('categoryId', category.itemId)
    const uploaded = await doctor(route + '/documents', 'POST', form)
    const task = await db.knowledgeTask.findUniqueOrThrow({ where: { id: uploaded.taskId } })
    await consume(db, task.id, async () => processIndex(db, task.dedupeKey, task.id))
    await db.knowledgeDocumentVersion.update({
      where: { id: uploaded.versionId },
      data: { reviewState: 'PUBLISHED', publishedAt: new Date(), audience: 'STAFF' },
    })
    await db.knowledgeDocument.update({
      where: { id: uploaded.id },
      data: { currentVersionId: uploaded.versionId },
    })
  }
  const result = await doctor('/knowledge/lookups/MEDICAL', 'POST', {
    question: '接诊前需要核对什么？',
    context: { page: '接诊工作台', departmentId: 'current' },
  })
  assert.equal(result.kind, 'MEDICAL')
  assert.equal(result.readOnly, true)
  assert.equal(result.mode, 'KEYWORD')
  assert.ok(Array.isArray(result.citations))

  assert.equal(
    await doctor('/knowledge/lookups/BILLING', 'POST', { question: '收费规则是什么？' }, [403]),
    403,
  )
  assert.equal(
    await doctor(
      '/knowledge/lookups/MEDICAL',
      'POST',
      { question: '收费规则是什么？', baseIds: [billing.id] },
      [403],
    ),
    403,
  )
})
