import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('7.5 收费业务与在岗状态联动', async (t) => {
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(day + 'T23:50:00+08:00') })
  const { db, session } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const admin = await session('10001'),
    main = await session('20001'),
    review = await session('20002')
  const setPolicy = async (denied: string[]) =>
    admin('/roles/收费员/permissions', 'PUT', {
      denied,
      expectedVersion: (await admin('/me')).policyVersions['收费员'],
    })
  await setPolicy(['账号激活'])
  const { id: windowId, version } = await db.cashWindow.update({
    where: { name: '门诊一号窗口' },
    data: { serviceHours: '全天' },
  })
  const action = (name: string) => '/outpatient/actions/' + name
  const post = (
    who: typeof main,
    name: string,
    body: object = {},
    status: number | number[] = 201,
    key?: string,
  ) => who('/cashier/' + name, 'POST', { windowId, ...body }, status, key)
  const shift = async (login: string, position: string) => {
    const { id } = await admin(action('shiftDraft'), 'POST', {
      windowId,
      position,
      login,
      days: [day],
      start: '23:51',
      end: '00:18',
      name: '业务联动测试班',
    })
    return { id, expectedVersion: 1 }
  }
  const primary = await shift('20001', 'PRIMARY'),
    second = await shift('20002', 'REVIEW')
  await admin(action('shiftPublish'), 'POST', { items: [primary, second] })
  await admin(action('windowControl'), 'POST', {
    id: windowId,
    scheduleEnabled: true,
    expectedVersion: version,
  })
  const punch = (who: typeof main, name: string, expectedVersion: number, status = 201) =>
    who(
      action(name),
      'POST',
      {
        id: who === main ? primary.id : second.id,
        expectedVersion,
        reason: '测试交接',
      },
      status,
    )
  const query = 'P1001'
  const tomorrow = () => db.clinicSlot.findFirstOrThrow({ where: { day: { gt: day } } })
  const book = async () => {
    const slot = await tomorrow()
    const result = await post(main, 'book', { query, id: slot.id, version: slot.version })
    return db.registration.findUniqueOrThrow({
      where: { number: result.id },
      include: { bill: true },
    })
  }
  const blocked = async (who: typeof main, names: string[]) => {
    for (const name of names)
      await post(who, name, { query, scheduleId: primary.id, duty: 'ON_DUTY' }, 403)
  }
  const primaryActions = [
    'lookup',
    'duplicate',
    'create',
    'activate',
    'schedule',
    'book',
    'checkin',
    'cancel',
    'orders',
    'claim',
    'pay',
    'release',
    'eligible',
    'refund',
  ]
  const all = [...primaryActions, 'review', 'print']
  await t.test('未到班、未签到和错误岗位不可办理业务，伪造岗位无效', async () => {
    await blocked(main, all)
    t.mock.timers.tick(60000)
    await blocked(main, ['pay', 'refund'])
    await punch(main, 'shiftIn', 2)
    await punch(review, 'shiftIn', 2)
    await blocked(review, primaryActions)
    await blocked(main, ['review'])
    await post(main, 'claim', { query, id: randomUUID(), windowId: randomUUID() }, 404)
    await post(main, 'history')
  })
  await t.test('挂号无收费权限时不代认领，认领与取消挂号同步考勤', async () => {
    await setPolicy(['账号激活', '门诊收费'])
    const unpaid = await book()
    assert.equal(unpaid.bill!.claimedBy, null)
    await post(main, 'cancel', { query, id: unpaid.id })
    await setPolicy(['账号激活'])
    const claim = await book()
    assert.equal(claim.bill!.claimScheduleId, primary.id)
    assert.equal((await post(main, 'dashboard')).pending.length, 1)
    await punch(main, 'shiftLeave', 3, 409)
    await post(main, 'cancel', { query, id: claim.id })
    const closed = await db.bill.findUniqueOrThrow({ where: { id: claim.bill!.id } })
    assert.equal(closed.status, '已关闭')
    assert.equal(closed.claimScheduleId, null)
    assert.equal(closed.claimedBy, null)
    assert.equal((await post(main, 'dashboard')).pending.length, 0)
  })
  const reg = await book(),
    bill = reg.bill!
  const body = { query, id: bill.id },
    pay = { ...body, amount: bill.amount, channel: '现金' }
  const key = randomUUID()
  const payments = () => db.payment.findMany({ where: { billId: bill.id } })
  await t.test('挂号自动认领可直接付款，重复付款只入账一次，票据和打印均可追溯班次', async () => {
    const orders = await post(main, 'orders', { query })
    assert.ok(orders.bills.find((b: { id: string }) => b.id === bill.id).claimed)
    await post(main, 'release', body)
    await post(main, 'pay', pay, 409)
    await post(main, 'claim', body)
    await post(main, 'pay', { ...pay, scheduleId: second.id }, 400)
    const race = await Promise.all([1, 2].map(() => post(main, 'pay', pay, [201, 409], key)))
    assert.ok(race.includes(201))
    assert.equal((await payments()).length, 1)
    const payment = (await payments())[0]!
    assert.equal(payment.scheduleId, primary.id)
    assert.equal((await post(main, 'pay', pay, 201, key)).ticket, payment.ticket)
    const history = await post(main, 'history')
    assert.equal(history.payments[0].shift.position, 'PRIMARY')
    await post(main, 'print', { id: payment.id })
    await post(review, 'print', { id: payment.id }, 404)
    assert.equal(
      (await db.printLog.findFirstOrThrow({ where: { paymentId: payment.id } })).scheduleId,
      primary.id,
    )
    assert.equal((await post(main, 'dashboard')).pending.length, 0)
  })
  await t.test('暂离后禁止新业务，允许核对原付款结果和历史，返岗后可退号', async () => {
    await punch(main, 'shiftLeave', 3)
    await blocked(main, all)
    assert.equal((await post(main, 'dashboard')).shiftTotals, null)
    await post(main, 'pay', pay, 403, key)
    assert.equal(
      (await post(main, 'paymentResult', pay, 201, key)).ticket,
      (await payments())[0]!.ticket,
    )
    await post(main, 'tickets')
    await post(main, 'closing')
    await punch(main, 'shiftResume', 4)
    await post(main, 'cancel', { query, id: reg.id })
  })
  await t.test('跨午夜后本班小计保留前日收款，按窗口和经办人隔离', async () => {
    t.mock.timers.tick(9 * 60000)
    const dashboard = await post(main, 'dashboard')
    assert.notEqual(dashboard.today, day)
    assert.deepEqual(dashboard.shiftTotals, { paid: bill.amount, refunded: 0 })
    assert.deepEqual((await post(review, 'dashboard')).shiftTotals, { paid: 0, refunded: 0 })
  })
  await t.test('仅在岗复核员可见他人待审核退费，按申请岗和复核岗分别留痕', async () => {
    const { id } = await post(main, 'refund', { ...body, quantities: [1], reason: '退号' })
    const request = () => db.refund.findUniqueOrThrow({ where: { id } })
    const queue = async () => (await post(review, 'refunds')).refunds
    assert.equal((await request()).requestScheduleId, primary.id)
    assert.equal((await queue())[0].requestShift.position, 'PRIMARY')
    await punch(review, 'shiftLeave', 3)
    assert.equal((await queue()).length, 0)
    const approve = { id, approve: true }
    await post(review, 'review', approve, 403)
    await post(main, 'review', approve, 403)
    await punch(review, 'shiftResume', 4)
    await setPolicy(['账号激活', '退费确认'])
    await post(review, 'review', approve, 403)
    assert.equal((await queue()).length, 0)
    await setPolicy(['账号激活'])
    const reviewKey = randomUUID()
    await post(review, 'review', approve, 201, reviewKey)
    await post(review, 'review', approve, 201, reviewKey)
    assert.equal((await request()).reviewScheduleId, second.id)
    assert.equal((await queue())[0].reviewShift.position, 'REVIEW')
    assert.equal((await payments()).length, 2)
    const returned = (await payments()).find((p) => p.kind === '退款')!
    assert.equal(returned.scheduleId, second.id)
    assert.deepEqual((await post(main, 'dashboard')).shiftTotals, {
      paid: bill.amount,
      refunded: 0,
    })
    assert.deepEqual((await post(review, 'dashboard')).shiftTotals, {
      paid: 0,
      refunded: bill.amount,
    })
    await post(review, 'print', { id: returned.id })
    assert.equal(
      (await db.printLog.findFirstOrThrow({ where: { paymentId: returned.id } })).scheduleId,
      second.id,
    )
  })
  await t.test('签退和班次结束立即停办，仍可完成本人日结和回执查询', async () => {
    await punch(main, 'shiftOut', 5, 409)
    const preview = await main('/outpatient/window-closing?id=' + primary.id + '&version=5')
    await main(action('shiftSettle'), 'POST', {
      id: primary.id,
      expectedVersion: 5,
      stamp: preview.stamp,
      cash: bill.amount,
    })
    await punch(main, 'shiftOut', 6)
    await blocked(main, all)
    const closing = await post(main, 'closing')
    await post(main, 'close', { day, stamp: closing.stamps[day], cash: bill.amount })
    assert.equal((await post(main, 'closing')).closings[0].net, bill.amount)
    t.mock.timers.tick(18 * 60000)
    await blocked(review, ['review', 'print'])
    await post(main, 'paymentResult', pay, 201, key)
    await post(review, 'history')
    const refundPreview = await review('/outpatient/window-closing?id=' + second.id + '&version=5')
    await review(action('shiftSettle'), 'POST', {
      id: second.id,
      expectedVersion: 5,
      stamp: refundPreview.stamp,
      cash: -bill.amount,
    })
    await punch(review, 'shiftOut', 6)
  })
})
