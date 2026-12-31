import test from 'node:test'
import assert from 'node:assert/strict'
import { testHospital } from './test-hospital'

test('8.6 · 模型配置、权限检索、问答会话与引用证据', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  const { db, session } = await testHospital(t)
  const { processIndex } = await import('../apps/api/src/modules/knowledge/indexer')
  const { consume } = await import('../apps/api/src/modules/knowledge/tasks')
  const admin = await session('10001')
  const doctor = await session('10021')
  const base = await admin('/knowledge/bases', 'POST', { name: '问答测试库', type: 'MEDICAL' })
  const route = '/knowledge/bases/' + base.id
  const category = await admin(route + '/categories', 'POST', { name: '制度', expectedVersion: 1 })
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
  form.set(
    'file',
    new Blob(['收费窗口交接班制度规定，交班前需要核对收费记录、票据和现金。']),
    'cashier.txt',
  )
  form.set('title', '收费窗口交接班制度')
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
  const search = await doctor('/knowledge/search', 'POST', {
    baseIds: [base.id],
    question: '交班前需要核对什么',
  })
  assert.equal(search.mode, 'KEYWORD')
  assert.equal(search.total, 1)
  assert.match(search.items[0].locator, /收费窗口交接班制度/)
  const conversation = await doctor('/knowledge/conversations', 'POST', {
    baseIds: [base.id],
    title: '收费制度咨询',
  })
  const message = await doctor(
    '/knowledge/conversations/' + conversation.id + '/messages',
    'POST',
    {
      requestId: 'qna-test-1',
      question: '交班前需要核对什么',
    },
  )
  assert.equal(message.state, 'COMPLETED')
  assert.equal(message.citations.length, 1)
  assert.match(message.body, /收费记录/)
  const duplicate = await doctor(
    '/knowledge/conversations/' + conversation.id + '/messages',
    'POST',
    {
      requestId: 'qna-test-1',
      question: '不同问题',
    },
  )
  assert.equal(duplicate.id, message.id)
  await admin('/knowledge/models', 'GET')
  await admin('/knowledge/models/CHAT', 'PUT', {
    provider: 'local',
    model: 'hos-local-chat',
    revision: '1',
    dimensions: 0,
    outboundPolicy: 'DENY',
    baseIds: [],
    enabled: true,
  })
  const tested = await admin('/knowledge/models/CHAT/test', 'POST', {})
  assert.equal(tested.externalCall, false)

  await t.test('8.10 · 灰度、并发检索、故障恢复、重建索引和撤权', async () => {
    const business = () => Promise.all([db.encounter.count(), db.bill.count(), db.payment.count()])
    const before = await business()
    const path = '/knowledge/conversations/' + conversation.id + '/messages'
    const find = (question = '交班前需要核对什么') =>
      doctor('/knowledge/search', 'POST', { baseIds: [base.id], question })
    const samples = await Promise.allSettled(
      Array.from({ length: 12 }, async (_, i) => {
        const start = performance.now()
        const result = await find(i % 2 ? 'xylophone' : '交班前需要核对什么')
        const correct =
          i % 2
            ? result.total === 0
            : result.total === 1 && result.items[0].versionId === uploaded.versionId
        return { duration: performance.now() - start, correct }
      }),
    )
    const rows = samples
      .flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      .sort((a, b) => a.duration - b.duration)
    const hits = rows.filter((r) => r.correct).length
    console.log(
      '隔离演练',
      JSON.stringify({
        requests: samples.length,
        p95Ms: Math.ceil(rows[Math.ceil(rows.length * 0.95) - 1]?.duration ?? 0),
        errorRate: 1 - rows.length / samples.length,
        correct: hits,
      }),
    )
    for (const r of samples) if (r.status === 'rejected') throw r.reason
    assert.equal(hits, samples.length)
    process.env.KNOWLEDGE_PILOT_DEPARTMENTS = 'another-department'
    assert.equal((await doctor('/knowledge/capabilities')).enabled, false)
    assert.equal((await admin('/knowledge/capabilities')).enabled, true)
    await doctor('/knowledge/bases', 'GET', undefined, 404)
    delete process.env.KNOWLEDGE_PILOT_DEPARTMENTS
    process.env.KNOWLEDGE_QA_ENABLED = '0'
    await doctor(path, 'POST', { question: '交班' }, 503)
    assert.equal((await find()).total, 1)
    delete process.env.KNOWLEDGE_QA_ENABLED
    const model = { provider: 'local', model: 'hos-local-chat', revision: '1' }
    await admin('/knowledge/models/CHAT', 'PUT', { ...model, enabled: false })
    await doctor(path, 'POST', { question: '交班' }, 503)
    assert.equal((await find()).total, 1)
    await admin('/knowledge/models/CHAT', 'PUT', { ...model, enabled: true })
    assert.equal((await doctor(path, 'POST', { question: '交班' })).state, 'COMPLETED')
    const rebuild = '/knowledge/versions/' + uploaded.versionId + '/reindex'
    const next = await doctor(rebuild, 'POST', {})
    assert.equal(
      await consume(db, next.taskId, async () => {
        throw Error('模拟存储不可用')
      }),
      false,
    )
    assert.equal((await find()).total, 1)
    await db.knowledgeTask.update({ where: { id: next.taskId }, data: { nextRunAt: new Date(0) } })
    const work = () =>
      consume(db, next.taskId, async (_h, _kind, key, lease) => {
        assert.equal((await doctor(rebuild, 'POST', {})).taskId, next.taskId)
        await processIndex(db, key, next.taskId, lease)
      })
    assert.equal(await work(), true)
    assert.equal(await work(), false)
    assert.equal((await find()).total, 1)
    assert.equal((await doctor(path)).total, 2)
    await doctor('/knowledge/favorites', 'POST', { targetType: 'MESSAGE', messageId: message.id })
    await doctor('/knowledge/favorites', 'POST', {
      targetType: 'DOCUMENT',
      documentId: uploaded.id,
    })
    assert.equal((await doctor('/knowledge/favorites')).total, 2)
    await admin(route + '/permissions', 'PUT', {
      expectedVersion: 4,
      rules: [{ subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'READ', effect: 'DENY' }],
    })
    await doctor('/knowledge/search', 'POST', { baseIds: [base.id], question: '交班' }, [403, 404])
    await doctor(path, 'POST', { question: '交班', requestId: 'qna-test-1' }, [403, 404])
    assert.equal((await doctor(path)).total, 0)
    assert.equal((await doctor('/knowledge/conversations')).items[0].latest, null)
    assert.equal((await doctor('/knowledge/favorites')).total, 0)
    assert.deepEqual(await business(), before)
  })
})
