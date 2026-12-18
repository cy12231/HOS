import test from 'node:test'
import assert from 'node:assert/strict'
import { testHospital } from './test-hospital'

test('第四阶段 · 医护核心业务联调', async (t) => {
  const { session, db } = await testHospital(t)
  const doc = await session('10021'),
    nurse = await session('10022'),
    other = await session('10026')
  const admin = await session('10001'),
    director = await session('10023')
  const base = '/encounters/260001/'
  const note = { expectedVersion: 0, submitted: false, complaint: '模拟主诉', note: '仅用于测试' }
  const start = base + 'start',
    records = base + 'records',
    orders = base + 'orders'
  await t.test('AC-07 接诊分配、幂等与逐次授权', async () => {
    await doc(orders, 'POST', { content: '模拟医嘱' }, 409)
    await doc('/encounters/260010/start', 'POST', {}, 404)
    await doc('/encounters/260012/start', 'POST', {}, 404)
    await nurse(start, 'POST', {}, 403)
    await doc(start, 'POST', {}, 400, '')
    const res = await doc(start, 'POST', {}, 201, 'accept-001')
    assert.deepEqual(await doc(start, 'POST', {}, 201, 'accept-001'), res)
    await doc(start, 'POST', {}, 409)
    assert.ok((await doc('/encounters/260001')).seen)
    await admin(records, 'GET', undefined, 403)
    await director(records, 'GET', undefined, 403)
    await nurse(records, 'POST', note, 403)
  })
  await t.test('病历草稿、诊断、修订、版本冲突与历史留痕', async () => {
    await doc(records, 'POST', note)
    await doc(records, 'POST', note, 409)
    const submitted = { ...note, expectedVersion: 1, submitted: true }
    await doc(records, 'POST', submitted, 400)
    const final = { ...submitted, diagnosis: '模拟诊断' }
    await doc(records, 'POST', final)
    await doc(records, 'POST', { ...final, expectedVersion: 2 }, 400)
    await doc(records, 'POST', {
      ...final,
      expectedVersion: 2,
      diagnosis: '模拟修订',
      reason: '更正测试',
    })
    const history = await (await session('10021'))(records)
    assert.equal(history.version, 3)
    assert.equal(history.items[0].diagnosis, '模拟修订')
    assert.equal(history.items[1].diagnosis, '模拟诊断')
    assert.equal(history.items[2].submitted, false)
    await doc('/encounters/260013/records', 'GET', undefined, 404)
  })
  await t.test('检查检验与处方明细原子写入、撤销与权限', async () => {
    const exam = await doc(base + 'exam-requests', 'POST', {
      category: '检查',
      project: '模拟项目',
      purpose: '联调测试',
    })
    await doc('/exam-requests/' + exam.id, 'PATCH', { expectedVersion: 1, reason: '撤销测试' })
    const item = { medicine: '测试品项', directions: '模拟说明', quantity: 1 }
    await doc(base + 'prescriptions', 'POST', { items: [item, { ...item, quantity: 0 }] }, 400)
    assert.equal(await db.prescriptionItem.count(), 0)
    const rx = await doc(base + 'prescriptions', 'POST', {
      items: [item, { ...item, quantity: 2 }],
    })
    assert.equal((await doc('/clinical/prescriptions')).items[0].medicines.length, 2)
    await nurse(base + 'prescriptions', 'POST', { items: [item] }, 403)
    await nurse('/clinical/prescriptions', 'GET', undefined, 403)
    await doc('/prescriptions/' + rx.id, 'PATCH', { expectedVersion: 1, reason: '测试作废' })
  })
  async function order(content = '模拟医嘱原文') {
    return doc(orders, 'POST', { content })
  }
  const execution = (id: string) => ({
    executionUnitId: id,
    expectedVersion: 1,
    encounter: '260001',
    performedAt: new Date().toISOString(),
    result: '模拟登记结果',
  })
  await t.test('AC-09 医嘱核对、执行回执、异常与原文不可改写', async () => {
    const entry = await doc(orders, 'POST', { content: '模拟医嘱原文' }, 201, 'create-order')
    await doc(orders, 'POST', { content: '另一个请求' }, 409, 'create-order')
    const url = '/orders/' + entry.id + '/executions'
    const body = { ...execution(entry.id), exception: '模拟异常' }
    assert.equal((await nurse('/orders/pending')).total, 1)
    assert.equal((await other('/orders/pending')).total, 0)
    await other(url, 'POST', body, 404)
    await doc(url, 'POST', body, 403)
    await nurse('/orders/' + entry.id, 'PATCH', { content: '篡改' }, 403)
    await nurse(url, 'POST', { ...body, content: '篡改' }, 400)
    await nurse(url, 'POST', { ...body, encounter: '260002' }, 409)
    const first = await nurse(url, 'POST', body, 201, 'execute-001')
    assert.deepEqual(await nurse(url, 'POST', body, 201, 'execute-001'), first)
    await nurse(url, 'POST', { ...body, result: '另一个结果' }, 409, 'execute-001')
    const report = (await doc('/clinical/orders')).items[0]
    assert.equal(report.status, '执行异常')
    assert.equal(report.content, '模拟医嘱原文')
    assert.equal(report.exception, '模拟异常')
    assert.equal(report.executor, '陈思敏')
    assert.equal(await db.orderExecution.count(), 1)
    assert.equal((await nurse('/orders/pending')).total, 0)
  })
  await t.test('AC-10 已停止的医嘱不能执行，失败审计可追溯', async () => {
    const o = await order()
    await doc('/orders/' + o.id, 'PATCH', { expectedVersion: 1, reason: '状态冲突测试' })
    await nurse('/orders/' + o.id + '/executions', 'POST', execution(o.id), 409)
    assert.equal(await db.orderExecution.count({ where: { orderId: o.id } }), 0)
    assert.match(
      (await db.audit.findFirst({
        where: { target: o.id, actor: '10022', action: '登记医嘱执行' },
      }))!.result,
      /状态/,
    )
  })
  await t.test('并发登记只能写入一条执行结果', async () => {
    const o = await order()
    const post = () => nurse('/orders/' + o.id + '/executions', 'POST', execution(o.id), [201, 409])
    assert.deepEqual((await Promise.all([post(), post()])).sort(), [201, 409])
    assert.equal(await db.orderExecution.count({ where: { orderId: o.id } }), 1)
  })
  await t.test('AC-08 体征、状态、护理措施、异常和任务', async () => {
    const measuredAt = new Date().toISOString()
    const vital = { temperature: 36.4, pulse: 71, measuredAt }
    await nurse(base + 'vital-signs', 'POST', { ...vital, pulse: -1 }, 400)
    await nurse(base + 'vital-signs', 'POST', vital)
    assert.equal((await nurse('/clinical/vital-signs')).items[0].details['体温（℃）'], 36.4)
    await nurse(base + 'status-events', 'POST', { state: '模拟状态' })
    await nurse(base + 'nursing-records', 'POST', {
      state: '模拟状态',
      measures: '测试措施',
      outcome: '测试记录',
    })
    await nurse(base + 'incidents', 'POST', {
      description: '模拟异常',
      response: '记录测试',
      occurredAt: measuredAt,
    })
    await doc('/clinical/nursing-records', 'GET', undefined, 403)
    const task = await nurse(base + 'nursing-tasks', 'POST', {
      content: '模拟任务',
      plannedAt: measuredAt,
    })
    const path = '/nursing-tasks/' + task.id
    await nurse(path, 'PATCH', { action: 'start', expectedVersion: 1 })
    const finish = { action: 'finish', result: '模拟完成', performedAt: new Date().toISOString() }
    await nurse(path, 'PATCH', { ...finish, expectedVersion: 1 }, 409)
    await nurse(path, 'PATCH', { ...finish, expectedVersion: 2 })
    assert.equal((await nurse('/clinical/nursing-tasks?status=已完成')).total, 1)
  })
  await t.test('交接与待办同时转移，原护士无法再操作，接班人接续医嘱', async () => {
    const handover = { recipient: '10026', state: '交班测试', pending: '模拟待办' }
    const task = await nurse(base + 'nursing-tasks', 'POST', {
      content: '交班任务',
      plannedAt: new Date().toISOString(),
    })
    const o = await order()
    await nurse(base + 'handovers', 'POST', { ...handover, recipient: '10033' }, 409)
    assert.equal((await nurse('/clinical/handovers')).total, 0)
    const res = await nurse(base + 'handovers', 'POST', handover, 201, 'handover-1')
    assert.deepEqual(await nurse(base + 'handovers', 'POST', handover, 201, 'handover-1'), res)
    await nurse('/encounters/260001', 'GET', undefined, 404)
    assert.equal((await other('/clinical/handovers')).items[0].assignee, '沈悦')
    assert.equal((await other('/clinical/nursing-tasks')).items[0].id, task.id)
    await other('/orders/' + o.id + '/executions', 'POST', execution(o.id))
    assert.equal((await doc('/clinical/orders?status=已执行')).total, 2)
  })
  await t.test('回执写入失败时回滚执行记录、医嘱状态和版本，原请求可以重试', async () => {
    const o = await order('模拟回滚验证')
    const path = '/orders/' + o.id + '/executions'
    const body = execution(o.id)
    // 仅在当前用例的独立 SQLite 库中，模拟本次事务最后一次业务写入失败。
    await db.$executeRaw`CREATE TRIGGER fail_receipt BEFORE INSERT ON clinical_receipts
      BEGIN SELECT RAISE(ABORT, 'rollback test'); END`
    try {
      await other(path, 'POST', body, 503, 'rollback-receipt')
    } finally {
      await db.$executeRaw`DROP TRIGGER fail_receipt`
    }
    assert.equal(await db.orderExecution.count({ where: { orderId: o.id } }), 0)
    const pending = await db.clinicalEntry.findUniqueOrThrow({ where: { id: o.id } })
    assert.equal(pending.status, '待执行')
    assert.equal(pending.version, 1)
    await other(path, 'POST', body, 201, 'rollback-receipt')
    assert.equal(await db.orderExecution.count({ where: { orderId: o.id } }), 1)
  })
  await t.test('撤权、跨科上下文和审计脱敏', async () => {
    await admin('/roles/医生/permissions', 'PUT', { denied: ['医嘱管理'], expectedVersion: 1 })
    await doc(orders, 'POST', { content: '越权' }, 403)
    await doc('/clinical/orders', 'GET', undefined, 403)
    await doc('/me/department', 'PUT', { department: 'lung', expectedVersion: 1 })
    await doc(records, 'GET', undefined, 409)
    await doc('/me')
    await doc(records, 'GET', undefined, 404)
    assert.doesNotMatch(
      JSON.stringify(await db.audit.findMany()),
      /模拟主诉|模拟诊断|模拟医嘱原文|交班测试/,
    )
  })
})
