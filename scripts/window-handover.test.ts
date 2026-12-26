import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('7.6 收费窗口交接班与班结', async (t) => {
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const base = Date.parse(day + 'T23:55:00+08:00')
  t.mock.timers.enable({ apis: ['Date'], now: base })
  const { db, session, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const admin = await session('10001'),
    a = await session('20001'),
    b = await session('20002'),
    dr = await session('10021')
  const prefix = '/outpatient/actions/',
    history = '/outpatient/window-handovers',
    list = '/outpatient/window-closings'
  const post = (
    who: typeof a,
    action: string,
    body: object,
    status: number | number[] = 201,
    key?: string,
  ) => who(prefix + action, 'POST', body, status, key)
  const policy = async (role: string, denied: string[]) =>
    admin('/roles/' + role + '/permissions', 'PUT', {
      denied,
      expectedVersion: (await admin('/me')).policyVersions[role],
    })
  const { id: windowId } = await post(admin, 'window', {
    name: '夜班测试',
    serviceHours: '全天',
    dept: 'heart',
    active: true,
    staff: ['20001', '20002'],
  })
  const next = localDay(new Date(base + 86400000))
  const plan = async (login: string, date: string, start: string, end: string) => {
    const { id } = await post(admin, 'shiftDraft', {
      windowId,
      login,
      days: [date],
      start,
      end,
      position: 'PRIMARY',
      name: '交班测试',
    })
    return { id, expectedVersion: 1 }
  }
  const first = await plan('20001', day, '23:56', '00:01')
  const second = await plan('20002', next, '00:01', '00:04')
  const third = await plan('20001', next, '00:04', '00:07')
  const last = await plan('20002', next, '00:07', '00:09')
  await post(admin, 'shiftPublish', { items: [first, second, third, last] })
  await post(admin, 'windowControl', { id: windowId, expectedVersion: 1, scheduleEnabled: true })
  const ref = (s: { id: string }, expectedVersion = 3) => ({ id: s.id, expectedVersion })
  const preview = (s: { id: string }, version = 3) =>
    '/outpatient/window-closing?id=' + s.id + '&version=' + version
  const enter = (who: typeof a, s: typeof first) => post(who, 'shiftIn', ref(s, 2))
  const step = (minutes: number) => t.mock.timers.tick(minutes * 60000)
  const patient = await db.patient.findFirstOrThrow({ where: { number: 'P1001' } })
  const w = await db.cashWindow.findUniqueOrThrow({ where: { id: windowId } })
  const order = async (amount: number) => {
    const bill = await db.bill.create({
      data: {
        amount,
        departmentId: w.departmentId,
        patientId: patient.id,
        lines: [],
        number: randomUUID(),
        status: '待缴费',
      },
    })
    return { windowId, id: bill.id, query: patient.number }
  }
  const lookup = (who: typeof a, status = 201) =>
    who('/cashier/lookup', 'POST', { windowId, query: patient.number }, status)
  const record = async (who: typeof a, id: string) =>
    (await who(history)).rows.find((h: { id: string }) => h.id === id)
  step(1)
  await enter(a, first)
  await t.test('本人预览、权限隔离、名单和班结控制', async () => {
    await dr(history, 'GET', undefined, 403)
    await admin(list, 'GET', undefined, 403)
    await b(preview(first), 'GET', undefined, 404)
    assert.equal((await b(list)).rows.length, 0)
    assert.equal((await a(list)).rows[0].id, first.id)
    const initial = await a(preview(first))
    assert.deepEqual(
      initial.candidates.map((s: { id: string }) => s.id),
      [second.id],
    )
    const input = { ...ref(first), stamp: initial.stamp, toId: second.id, cash: 0 }
    await post(a, 'shiftOut', { ...ref(first), reason: '未交接' }, 409)
    await post(a, 'shiftSettle', { ...input, toId: last.id }, 409)
    await post(a, 'shiftSettle', { ...input, toId: null }, 409)
    await policy('收费员', ['班结'])
    await post(a, 'shiftSettle', input, 403)
    await policy('收费员', ['交接班管理'])
    await post(a, 'shiftSettle', input, 403)
    await policy('收费员', ['退费确认', '账号激活'])
    const body = await order(1200)
    await a('/cashier/claim', 'POST', body)
    await post(a, 'shiftSettle', input, 409)
    await a('/cashier/pay', 'POST', { ...body, channel: '现金', amount: 1200 })
    await post(a, 'shiftSettle', input, 409)
    assert.equal(await db.cashierShiftClosing.count(), 0)
  })
  step(4)
  const another = await order(600)
  await a('/cashier/claim', 'POST', another)
  await a('/cashier/pay', 'POST', { ...another, channel: '微信', amount: 600 })
  const v = await a(preview(first))
  const input = { ...ref(first), stamp: v.stamp, toId: second.id, cash: 1200, notes: '现金已核对' }
  const key = randomUUID()
  const submit = (status: number | number[]) => post(a, 'shiftSettle', input, status, key)
  await t.test('跨日合并、金额校验、并发与幂等，班结后立即停止业务', async () => {
    assert.equal(v.received, 1800)
    assert.equal(v.expectedCash, 1200)
    assert.deepEqual(v.snapshot.events.map((p: { day: string }) => p.day).sort(), [day, next])
    await post(a, 'shiftSettle', { ...input, cash: 0 }, 400)
    await post(a, 'shiftSettle', { ...input, net: 3000 }, 400)
    const results = await Promise.all([submit([201, 409]), submit([201, 409])])
    assert.ok(results.includes(201))
    assert.equal(await db.cashierHandover.count(), 1)
    assert.equal(await db.cashierShiftClosing.count(), 1)
    assert.equal(await db.cashierAttendance.count({ where: { event: 'BEGIN_HANDOVER' } }), 1)
    await post(a, 'shiftSettle', input, 409)
    const saved = await a(preview(first))
    assert.equal(saved.net, 1800)
    assert.equal(saved.difference, 0)
    await lookup(a, 403)
    await post(a, 'shiftOut', { ...ref(first, 4), reason: '交接中' }, 409)
  })
  const h = await submit(201)
  const accept = ref(h, 1)
  await t.test('接班仅限当班指定人员，确认后放行接班人并允许交班人签退', async () => {
    assert.equal((await record(admin, h.id)).from.closing.actualCash, 1200)
    assert.equal((await record(b, h.id)).canAccept, false)
    await post(a, 'handoverAccept', accept, 403)
    await post(b, 'handoverAccept', accept, 409)
    await post(admin, 'handoverResolve', { ...accept, reason: '未超时' }, 409)
    step(1)
    await enter(b, second)
    await lookup(b, 403)
    await b(preview(second), 'GET', undefined, 409)
    assert.equal((await record(b, h.id)).canAccept, true)
    await post(b, 'handoverAccept', accept)
    await post(b, 'handoverAccept', accept, 409)
    await lookup(b)
    await post(a, 'shiftOut', ref(first, 4))
    assert.equal((await record(admin, h.id)).status, 'CONFIRMED')
    assert.equal((await a(preview(first))).received, 1800)
  })
  await t.test('差额原值留存，审批权限独立，接班前禁止业务', async () => {
    const v = await b(preview(second))
    const h = await post(b, 'shiftSettle', {
      ...ref(second),
      stamp: v.stamp,
      toId: third.id,
      cash: 500,
      reason: '测试盘盈',
    })
    assert.equal(h.status, 'EXCEPTION')
    const close = { ...ref(h, 1), reason: '已核实差异并登记' }
    await post(b, 'handoverResolve', close, 403)
    await policy('超级管理员', ['异常交班审批'])
    await post(admin, 'handoverResolve', close, 403)
    await policy('超级管理员', [])
    step(3)
    await enter(a, third)
    await lookup(a, 403)
    await post(admin, 'handoverResolve', close)
    await post(admin, 'handoverResolve', close, 409)
    const review = await record(admin, h.id)
    assert.equal(review.status, 'CLOSED')
    assert.equal(review.reviewer.login, '10001')
    assert.match(review.exceptionReason, /测试盘盈/)
    assert.match(review.exceptionReason, /核实差异/)
    assert.equal((await b(preview(second))).difference, 500)
    await lookup(a)
    await post(b, 'shiftOut', ref(second, 4))
  })
  await t.test('接班人主动上报异常，管理员办结后可独立零流水班结', async () => {
    step(3)
    await enter(b, last)
    await lookup(b, 403)
    await b(preview(last), 'GET', undefined, 409)
    assert.equal(
      (await b('/outpatient/window-attendance')).rows.find((s: { id: string }) => s.id === last.id)
        .label,
      '等待交班',
    )
    const v = await a(preview(third))
    const link = await post(a, 'shiftSettle', {
      ...ref(third),
      stamp: v.stamp,
      toId: last.id,
      cash: 0,
    })
    await post(b, 'handoverReport', { ...ref(link, 1), reason: '备用金待核实' })
    await post(b, 'handoverAccept', ref(link, 2), 409)
    await post(admin, 'handoverResolve', { ...ref(link, 2), reason: '已核对' })
    await post(a, 'shiftOut', ref(third, 4))
    const result = await b(preview(last))
    assert.deepEqual(result.candidates, [])
    assert.equal(
      (await post(b, 'shiftSettle', { ...ref(last), stamp: result.stamp, cash: 0 })).status,
      'CLOSED',
    )
    await post(b, 'shiftOut', { ...ref(last, 4), reason: '已核对' })
    assert.equal(await db.cashierShiftClosing.count(), 4)
    assert.equal((await admin(history)).rows.length, 4)
    assert.equal((await a(history)).rows.length, 3)
    assert.ok(
      await db.audit.count({
        where: { action: '确认班结并交班', result: '成功', target: link.id },
      }),
    )
  })
  await t.test('无人接班时仅超时后允许管理员办结并登记缺勤', async () => {
    const early = await plan('20001', next, '00:10', '00:12')
    const absent = await plan('20002', next, '00:12', '00:14')
    await post(admin, 'shiftPublish', { items: [early, absent] })
    step(3)
    await enter(a, early)
    const v = await a(preview(early))
    const link = await post(a, 'shiftSettle', {
      ...ref(early),
      stamp: v.stamp,
      toId: absent.id,
      cash: 0,
    })
    const data = { ...ref(link, 1), reason: '未到岗，现金已移交值班主管' }
    await post(admin, 'handoverResolve', data, 409)
    step(4)
    await post(admin, 'shiftAbsent', { ...ref(absent, 2), reason: '未到岗' }, 409)
    await post(admin, 'handoverResolve', data)
    await post(admin, 'shiftAbsent', { ...ref(absent, 2), reason: '未到岗' })
    await post(a, 'shiftOut', ref(early, 4))
    assert.equal((await record(admin, link.id)).status, 'CLOSED')
  })
})
