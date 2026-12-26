import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

type Shift = {
  id: string
  windowId: string
  status: string
  position: string
  version: number
  cashier: { login: string }
}
type Issue = { type: string; status: string }
type Bill = { id: string; amount: number; claimed: boolean; ref: string }

test('7.9 从调班到退费、接班、日结和停窗的连续业务验收', async (t) => {
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const base = Date.parse(day + 'T23:45:00+08:00')
  t.mock.timers.enable({ apis: ['Date'], now: base })
  const step = (minutes: number) => t.mock.timers.tick(minutes * 60000)
  const { db, session } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const admin = await session('10001'),
    head = await session('10023'),
    a = await session('20001'),
    b = await session('20002')
  type Caller = typeof a
  const action = (who: Caller, cmd: string, body: object, status = 201) =>
    who('/outpatient/actions/' + cmd, 'POST', body, status)
  const config = {
    code: 'CK-079',
    name: '联调综合窗口',
    dept: 'heart',
    location: '一楼',
    serviceHours: '23:45-23:59',
    active: true,
    staff: ['20001', '20002'],
  }
  const { id: windowId } = await action(admin, 'window', config)
  const desk = (who: Caller, name: string, body: object = {}, status = 201, key?: string) =>
    who('/cashier/' + name, 'POST', { windowId, ...body }, status, key)
  const calendar = async (who: Caller): Promise<Shift[]> =>
    (await who('/outpatient/window-calendar?from=' + day + '&to=' + day)).rows.filter(
      (s: Shift) => s.windowId === windowId,
    )
  const scope = '?from=' + day + '&to=' + day + '&windowId=' + windowId
  const stats = () => admin('/outpatient/window-statistics' + scope)
  const alerts = async (): Promise<Issue[]> =>
    (await admin('/outpatient/window-alerts' + scope)).alerts
  const has = async (type: string) => (await alerts()).some((r) => r.type === type)
  const ref = (s: { id: string }, expectedVersion: number) => ({ id: s.id, expectedVersion })
  const draft = async (login: string, position: string, start: string, end: string) =>
    ref(
      await action(admin, 'shiftDraft', {
        windowId,
        login,
        position,
        start,
        end,
        days: [day],
        name: '联调晚班',
      }),
      1,
    )
  const original = await draft('20001', 'PRIMARY', '23:48', '23:54')
  const review = await draft('20002', 'REVIEW', '23:47', '23:54')
  const successor = await draft('20002', 'PRIMARY', '23:54', '23:59')
  assert.equal((await calendar(head)).length, 0)
  await action(admin, 'shiftPublish', { items: [original, review, successor] })
  await action(admin, 'windowControl', { id: windowId, scheduleEnabled: true, expectedVersion: 1 })
  await admin('/roles/收费员/permissions', 'PUT', {
    denied: ['账号激活'],
    expectedVersion: (await admin('/me')).policyVersions.收费员,
  })
  const request = await action(a, 'shiftApply', {
    ...ref(original, 2),
    kind: 'CHANGE',
    day,
    start: '23:47',
    end: '23:54',
    reason: '提前到岗',
  })
  await action(admin, 'shiftReview', { ...ref(request, 1), agree: true })
  const active = (rows: Shift[]) => rows.filter((s) => s.status === 'PUBLISHED')
  const [primary] = active(await calendar(a))
  assert.ok(primary)
  assert.notEqual(primary.id, original.id)
  assert.equal(active(await calendar(head)).length, 3)
  assert.equal((await stats()).total.shifts, 3)
  await head('/outpatient/window-statistics' + scope, 'GET', undefined, 403)
  const query = 'P1001'
  await desk(a, 'lookup', { query }, 403)
  step(2)
  await action(a, 'shiftIn', ref(primary, primary.version))
  await action(b, 'shiftIn', ref(review, 2))
  assert.equal(await has('主岗空缺'), false)
  const listed = await desk(a, 'schedule', { query })
  const slot = listed.slots.find((s: { day: string }) => s.day > day)
  assert.ok(slot)
  const registration = await desk(a, 'book', { query, id: slot.id, version: slot.version })
  const order = await desk(a, 'orders', { query: registration.id })
  const bill = order.bills.find((item: Bill) => item.ref === registration.id) as Bill
  assert.ok(bill?.claimed)
  assert.equal(bill.amount, slot.fee)
  const pay = { query, id: bill.id, amount: bill.amount, channel: '现金' }
  const payKey = randomUUID()
  const paid = await desk(a, 'pay', pay, 201, payKey)
  assert.equal((await desk(a, 'pay', pay, 201, payKey)).ticket, paid.ticket)
  assert.equal((await stats()).total.net, bill.amount)
  await desk(b, 'pay', pay, 403)
  const history = await desk(a, 'tickets')
  assert.equal(history.payments[0].ticket, paid.ticket)
  await desk(a, 'print', { id: history.payments[0].id })
  const booked = (await desk(a, 'schedule', { query })).registrations.find(
    (r: { number: string }) => r.number === registration.id,
  )
  assert.equal(booked.status, '待就诊')
  await desk(a, 'cancel', { query, id: booked.id })
  const refund = await desk(a, 'refund', {
    query,
    id: bill.id,
    quantities: [1],
    reason: '窗口退号',
  })
  await desk(a, 'review', { id: refund.id, approve: true }, 403)
  await desk(b, 'review', { id: refund.id, approve: true })
  const report = await stats()
  assert.deepEqual([report.total.charges, report.total.refunds, report.total.net], [1, 1, 0])
  assert.equal(report.cashiers.find((r: { id: string }) => r.id === '20002').net, -bill.amount)
  const settle = async (
    who: Caller,
    s: { id: string },
    expectedVersion: number,
    cash: number,
    toId?: string,
  ) => {
    const draft = await who('/outpatient/window-closing?id=' + s.id + '&version=' + expectedVersion)
    assert.equal(draft.expectedCash, cash)
    return action(who, 'shiftSettle', {
      ...ref(s, expectedVersion),
      stamp: draft.stamp,
      cash,
      toId,
    })
  }
  step(7)
  await settle(b, review, 3, -bill.amount)
  await action(b, 'shiftOut', ref(review, 4))
  await action(b, 'shiftIn', ref(successor, 2))
  const duty = async (who: Caller) =>
    (await who('/outpatient/window-attendance')).rows.find((s: Shift) => s.id === successor.id)
      .label
  assert.equal(await duty(admin), '等待交班')
  assert.equal(await duty(b), '等待交班')
  assert.ok(await has('等待交班'))
  await desk(b, 'lookup', { query }, 403)
  const handoff = await settle(a, primary, primary.version + 1, bill.amount, successor.id)
  assert.equal(await duty(admin), '待接班')
  await desk(b, 'lookup', { query }, 403)
  assert.ok(await has('待确认接班'), '已签到但不能收费的主岗需提示交接')
  await action(b, 'handoverAccept', ref(handoff, 1))
  assert.equal(await has('待确认接班'), false)
  await desk(b, 'lookup', { query })
  await action(a, 'shiftOut', ref(primary, primary.version + 2))
  step(5)
  await action(b, 'shiftOut', ref(successor, 3))
  step(1)
  const stop = { ...config, id: windowId, expectedVersion: 2, active: false, staff: [] }
  await action(admin, 'window', stop, 409)
  const missing = async () => (await alerts()).filter((r) => r.type === '未日结').length
  assert.equal(await missing(), 2)
  const close = async (who: Caller, cash: number) => {
    const preview = await desk(who, 'closing')
    const payload = { day, stamp: preview.stamps[day], cash }
    const key = randomUUID()
    const receipt = await desk(who, 'close', payload, 201, key)
    assert.equal((await desk(who, 'close', payload, 201, key)).id, receipt.id)
    assert.equal((await desk(who, 'closing')).closings[0].net, cash)
  }
  await close(a, bill.amount)
  assert.equal(await missing(), 1)
  await close(b, -bill.amount)
  assert.deepEqual(await alerts(), [])
  const totals = (await stats()).total
  assert.deepEqual(
    [totals.signed, totals.settled, totals.net, totals.received, totals.refunded],
    [3, 2, 0, bill.amount, bill.amount],
  )
  await action(admin, 'window', stop)
  await desk(a, 'history', {}, 404)
  assert.deepEqual((await stats()).total, totals)
  assert.equal(await db.payment.count({ where: { windowId } }), 2)
  assert.equal(await db.closing.count({ where: { windowId } }), 2)
})
