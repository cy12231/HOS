import test from 'node:test'
import assert from 'node:assert/strict'
import { testHospital } from './test-hospital'

test('8.5 · 投稿、专业审核、患者发布、撤回与审核授权', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  const { db, session } = await testHospital(t)
  const { processIndex } = await import('../apps/api/src/modules/knowledge/indexer')
  const { consume } = await import('../apps/api/src/modules/knowledge/tasks')
  const admin = await session('10001'),
    doctor = await session('10021'),
    nurse = await session('10022')
  const base = await admin('/knowledge/bases', 'POST', {
    name: '审核发布库',
    type: 'PATIENT_SERVICE',
  })
  const route = '/knowledge/bases/' + base.id
  const category = await admin(route + '/categories', 'POST', {
    name: '患者指南',
    expectedVersion: 1,
  })
  const nurseId = (await db.user.findUniqueOrThrow({ where: { login: '10022' } })).id
  await admin('/knowledge/reviewer-grants', 'POST', {
    userId: nurseId,
    specialty: '护理健康宣教',
    validFrom: new Date(Date.now() - 86400000).toISOString(),
    validUntil: new Date(Date.now() + 86400000).toISOString(),
  })
  await admin(route + '/permissions', 'PUT', {
    expectedVersion: 2,
    rules: [
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'READ', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'CONTRIBUTE', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'DOWNLOAD', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'NURSE', action: 'READ', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'NURSE', action: 'REVIEW', effect: 'ALLOW' },
      { subjectType: 'PATIENT', action: 'READ', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'SUPER_ADMIN', action: 'PUBLISH', effect: 'ALLOW' },
    ],
  })
  await admin(route + '/status', 'POST', { expectedVersion: 3, active: true })
  const form = new FormData()
  form.set('file', new Blob(['患者就诊与护理指南']), 'guide.txt')
  form.set('title', '患者指南')
  form.set('categoryId', category.itemId)
  const uploaded = await doctor(route + '/documents', 'POST', form)
  const task = await db.knowledgeTask.findUniqueOrThrow({ where: { id: uploaded.taskId } })
  await consume(db, task.id, async () => processIndex(db, task.dedupeKey, task.id))
  await doctor('/knowledge/versions/' + uploaded.versionId + '/submit', 'POST', {
    expectedVersion: 1,
  })
  await doctor(
    '/knowledge/versions/' + uploaded.versionId + '/review',
    'POST',
    { action: 'APPROVE' },
    403,
  )
  assert.equal((await nurse('/knowledge/reviews?baseId=' + base.id)).items.length, 1)
  assert.equal((await admin('/knowledge/reviews?baseId=' + base.id)).items.length, 1)
  await admin(
    '/knowledge/versions/' + uploaded.versionId + '/review',
    'POST',
    { action: 'APPROVE' },
    403,
  )
  await nurse('/knowledge/versions/' + uploaded.versionId + '/review', 'POST', {
    action: 'APPROVE',
    audience: 'PATIENT',
  })
  const publish = '/knowledge/versions/' + uploaded.versionId + '/publish'
  await nurse(publish, 'POST', { audience: 'PATIENT' }, 403)
  await admin(publish, 'POST', { audience: 'STAFF' }, 409)
  const attempt = () => admin(publish, 'POST', { audience: 'PATIENT' }, [201, 409])
  assert.deepEqual((await Promise.all([attempt(), attempt()])).sort(), [201, 409])
  assert.equal(
    await db.knowledgeReview.count({
      where: { versionId: uploaded.versionId, action: 'PUBLISHED' },
    }),
    1,
  )
  const version = await db.knowledgeDocumentVersion.findUniqueOrThrow({
    where: { id: uploaded.versionId },
  })
  assert.equal(version.reviewState, 'PUBLISHED')
  assert.equal(version.audience, 'PATIENT')
  assert.equal(
    (await db.knowledgeDocument.findUniqueOrThrow({ where: { id: uploaded.id } })).currentVersionId,
    uploaded.versionId,
  )
  assert.ok((await db.knowledgeReview.count({ where: { versionId: uploaded.versionId } })) >= 3)
  await admin('/knowledge/versions/' + uploaded.versionId + '/withdraw', 'POST', {})
  assert.equal(
    (await db.knowledgeDocumentVersion.findUniqueOrThrow({ where: { id: uploaded.versionId } }))
      .reviewState,
    'WITHDRAWN',
  )
  assert.equal(
    (await db.knowledgeDocument.findUniqueOrThrow({ where: { id: uploaded.id } })).currentVersionId,
    null,
  )
  await admin('/knowledge/reviewer-grants?active=1')
})
