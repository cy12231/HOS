import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Request } from 'express'
import { testHospital } from './test-hospital'

test('8.9 · 权限隔离、上海自然日、重试、反馈与计价复算', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  process.env.KNOWLEDGE_STATS_MIN_SAMPLE = '3'
  const { db, session, localDay } = await testHospital(t)
  const admin = await session('10001')
  const director = await session('10023')
  const other = await session('10032')
  const doctor = await session('10021')
  const path = '/knowledge/statistics'
  const get = path + '?days=7'
  assert.equal((await admin(path)).summary.baseCount, 0)
  assert.equal((await admin(path)).summary.satisfactionRate, null)
  assert.equal((await admin(path + '?days=90')).daily.length, 90)
  for (const p of [path, path + '/topics', '/knowledge/stats'])
    await doctor(p, 'GET', undefined, 403)
  for (const q of ['?days=8', '?days=7&days=7', '?departmentId=heart'])
    await admin(path + q, 'GET', undefined, 400)
  const base = await director('/knowledge/bases', 'POST', { name: '心内统计', type: 'MEDICAL' })
  const otherBase = await other('/knowledge/bases', 'POST', { name: '呼吸统计', type: 'NURSING' })
  await admin('/knowledge/bases', 'POST', { name: '全院资料', type: 'HOSPITAL' })
  const { departmentId, hospitalId } = await db.knowledgeBase.findUniqueOrThrow({
    where: { id: base.id },
  })
  const route = '/knowledge/bases/' + base.id
  await director(route + '/permissions', 'PUT', {
    expectedVersion: 1,
    rules: ['READ', 'ASK'].map((action) => ({
      subjectType: 'STAFF',
      roleCode: 'DOCTOR',
      departmentId,
      action,
      effect: 'ALLOW',
    })),
  })
  await director(route + '/status', 'POST', { expectedVersion: 2, active: true })
  const chat = await doctor('/knowledge/conversations', 'POST', {
    baseIds: [base.id],
    title: '私密会话',
  })
  const messages = '/knowledge/conversations/' + chat.id + '/messages'
  const ask = (requestId: string) =>
    doctor(messages, 'POST', { requestId, question: '原始问题不可见' })
  const first = await ask('stats-1')
  assert.equal((await ask('stats-1')).id, first.id)
  const second = await ask('stats-2')
  await ask('stats-3')
  for (const [id, rating] of [
    [first.id, 'NOT_HELPFUL'],
    [first.id, 'HELPFUL'],
    [second.id, 'NOT_HELPFUL'],
  ])
    await doctor(messages + '/' + id + '/feedback', 'PUT', { rating, comment: '私密评价' })
  const initial = await director(get)
  assert.equal(initial.summary.queryCount, 3)
  assert.equal(initial.summary.missCount, 3)
  assert.equal(initial.summary.satisfactionRate, 50)
  assert.equal(initial.summary.feedbackCount, 2)
  assert.equal(initial.summary.callCount, 3)
  assert.equal(initial.summary.costMicros, '0')
  assert.equal(initial.summary.baseCount, 1)
  assert.equal(initial.daily.length, 7)
  assert.equal(initial.daily.at(-1).date, localDay())
  assert.match(initial.range.from, /T16:00:00.000Z$/)
  assert.equal((await other(get)).summary.queryCount, 0)
  assert.equal((await admin('/knowledge/stats')).summary.baseCount, 3)
  assert.equal((await director(path + '/topics')).topics[0].misses, 3)
  assert.doesNotMatch(
    JSON.stringify(initial),
    /私密|原始问题|呼吸统计|全院资料|stats-1|messageId|requestId|comment/,
  )
  const common = { hospitalId, departmentId, baseIds: [base.id], purpose: 'CHAT', durationMs: 120 }
  const requestId = randomUUID()
  const call = {
    ...common,
    model: '模拟模型',
    requestId,
    inputTokens: 12,
    outputTokens: 8,
    priceRevision: '测试定价',
    costMicros: 12000n,
  }
  await db.knowledgeUsageEvent.createMany({
    data: [
      { ...call, result: 'TIMEOUT' },
      { ...call, result: 'HIT', attempt: 2 },
      { ...common, result: 'FAILED', requestId: randomUUID() },
      { ...common, result: 'TIMEOUT', requestId: randomUUID(), model: '缺价模型' },
      { ...common, result: 'STOPPED', requestId: randomUUID() },
      { ...common, result: 'CONFLICT', requestId: randomUUID() },
      {
        ...common,
        result: 'SUCCESS',
        purpose: 'PREVIEW',
        createdAt: new Date(initial.range.from),
        requestId: randomUUID(),
      },
      {
        ...common,
        result: 'SUCCESS',
        purpose: 'PREVIEW',
        createdAt: new Date(+new Date(initial.range.from) - 1),
        requestId: randomUUID(),
      },
      { ...common, result: 'HIT', baseIds: [base.id, otherBase.id], requestId: randomUUID() },
    ],
  })
  const stats = await director(get)
  const s = stats.summary
  assert.equal(s.queryCount, 8)
  assert.equal(s.hitRate, 20)
  assert.equal(s.failureRate, 28.57)
  assert.equal(s.stoppedCount, 1)
  assert.equal(s.conflictCount, 1)
  assert.equal(s.timeoutCount, 1)
  assert.equal(s.failedCount, 1)
  assert.equal(s.callCount, 6)
  assert.equal(s.costMicros, null)
  assert.equal(s.pendingPrice, 1)
  assert.equal(
    stats.models.find((m: { model: string }) => m.model === '模拟模型').costMicros,
    '24000',
  )
  assert.equal(stats.daily[0].reads, 1)
  assert.equal(s.readCount, 1)
  assert.equal((await admin(get)).summary.queryCount, 9)
  const { beginUsage, failedUsage } = await import('../apps/api/src/modules/knowledge/usage')
  const retry = {} as Request
  await beginUsage(retry, db, { hospitalId, departmentId }, [base.id], Date.now(), 'CHAT', {
    id: chat.id,
    key: 'retry-after-rollback',
  })
  await failedUsage(retry, db, new Error('模拟失败，不应进入统计正文'))
  assert.equal((await director(get)).summary.failedCount, 2)
  await ask('retry-after-rollback')
  const recovered = await director(get)
  assert.equal(recovered.summary.queryCount, 9)
  assert.equal(recovered.summary.failedCount, 1)
  assert.equal(recovered.summary.missCount, 4)
  assert.doesNotMatch(JSON.stringify(recovered), /模拟失败|retry-after-rollback/)
  await db.knowledgePermission.create({
    data: {
      baseId: base.id,
      subjectType: 'STAFF',
      roleCode: 'DEPARTMENT_DIRECTOR',
      departmentId,
      action: 'STATS',
      effect: 'DENY',
    },
  })
  assert.equal((await director(get)).summary.queryCount, 0)
  await db.policy.update({ where: { role: 'DEPARTMENT_DIRECTOR' }, data: { denied: ['知识统计'] } })
  await director(get, 'GET', undefined, 403)
  await director(path + '/topics', 'GET', undefined, 403)
})
