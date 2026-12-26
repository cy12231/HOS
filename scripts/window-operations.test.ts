import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('7.8 窗口运营统计与异常监管', async (t) => {
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const base = Date.parse(day + 'T23:55:00+08:00')
  t.mock.timers.enable({ apis: ['Date'], now: base })
  const { db, session, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const next = localDay(new Date(base + 86400000))
  const admin = await session('10001'),
    a = await session('20001'),
    director = await session('10023')
  const stats = '/outpatient/window-statistics',
    alerts = '/outpatient/window-alerts'
  const post = (who: typeof a, action: string, body: object, status = 201) =>
    who('/outpatient/actions/' + action, 'POST', body, status)
  const deny = async (...denied: string[]) =>
    admin('/roles/超级管理员/permissions', 'PUT', {
      denied,
      expectedVersion: (await admin('/me')).policyVersions['超级管理员'],
    })
  await t.test('独立菜单、来源权限、岗位边界与日期限制', async () => {
    const me = await admin('/me')
    for (const name of ['窗口运营统计', '窗口异常监管', '在岗监管', '交接班记录'])
      assert.ok(me.windowPermissions.includes(name))
    assert.ok(me.permissions.includes('财务监管'))
    const month = await admin(stats + '?from=2026-01-01&to=2026-01-31')
    assert.equal(month.days.length, 31)
    for (const url of [stats, alerts]) {
      await a(url, 'GET', undefined, 403)
      await director(url, 'GET', undefined, 403)
      for (const q of [
        '?from=2026-02-29',
        '?from=2026-01-01&to=2026-02-01',
        '?from=' + next + '&to=' + day,
        '?windowId=x',
        '?staffId=x',
      ])
        await admin(url + q, 'GET', undefined, 400)
    }
    await deny('窗口异常监管')
    await admin(alerts, 'GET', undefined, 403)
    await admin(stats)
    await deny('窗口运营统计')
    await admin(stats, 'GET', undefined, 403)
    await admin(alerts)
    for (const p of ['财务监管', '在岗监管', '交接班记录']) {
      await deny(p)
      await admin(stats, 'GET', undefined, 403)
      await admin(alerts, 'GET', undefined, 403)
    }
    await deny()
  })
  const { id: windowId } = await post(admin, 'window', {
    name: '运营验证窗口',
    serviceHours: '全天',
    dept: 'heart',
    active: true,
    staff: ['20001', '20002'],
  })
  const w = await db.cashWindow.findUniqueOrThrow({ where: { id: windowId } })
  const plan = async (login: string, date: string, start: string, end: string) => {
    const { id } = await post(admin, 'shiftDraft', {
      windowId,
      login,
      days: [date],
      start,
      end,
      position: 'PRIMARY',
      name: '跨日测试',
    })
    return { id, expectedVersion: 1 }
  }
  const first = await plan('20001', day, '23:56', '00:02'),
    second = await plan('20002', next, '00:02', '00:06')
  const scope = '?windowId=' + windowId + '&from=' + day + '&to=' + next
  const report = () => admin(stats + scope)
  type Row = {
    type: string
    reviewDay?: string
    status: string
    action?: { command: string; id: string; expectedVersion: number }
  }
  const read = async (): Promise<Row[]> => (await admin(alerts + scope)).alerts
  const find = async (type: string) => (await read()).find((r) => r.type === type)
  const step = (mins: number) => t.mock.timers.tick(mins * 60000)
  assert.equal((await report()).total.shifts, 0)
  assert.deepEqual(await read(), [])
  await post(admin, 'shiftPublish', { items: [first, second] })
  await post(admin, 'windowControl', { id: windowId, expectedVersion: 1, scheduleEnabled: true })
  assert.ok(await find('主岗空缺'))
  step(2)
  assert.ok(await find('未到岗'))
  await post(a, 'shiftIn', { id: first.id, expectedVersion: 2 })
  assert.equal(await find('主岗空缺'), undefined)
  assert.ok(await find('迟到'))
  const patient = await db.patient.findFirstOrThrow({ where: { number: 'P1001' } })
  const pay = async (amount: number, channel: string) => {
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
    const body = { id: bill.id, windowId, query: patient.number }
    await a('/cashier/claim', 'POST', body)
    await a('/cashier/pay', 'POST', { ...body, channel, amount })
    return bill.id
  }
  const billId = await pay(1200, '现金')
  step(3)
  await pay(600, '微信')
  await t.test('跨日流水分开，班次按开班日统计，排除线上支付及患者明细', async () => {
    const before = (await admin(stats)).total.received
    await db.payment.create({
      data: {
        day: next,
        windowId: '00000000-0000-4000-8000-000000000000',
        windowName: '线上自助',
        actor: '线上自助',
        channel: '微信',
        kind: '收费',
        amount: 900,
        ticket: randomUUID(),
        billId,
      },
    })
    assert.equal((await admin(stats)).total.received, before)
    const result = await report()
    assert.equal(result.total.charges, 2)
    assert.equal(result.total.received, 1800)
    assert.equal(result.total.late, 1)
    assert.equal(result.total.signed, 1)
    assert.equal(result.channels.length, 2)
    assert.equal(result.windows.length, 1)
    assert.equal(result.cashiers.length, 2)
    assert.deepEqual(
      result.days.map((d: { received: number }) => d.received),
      [1200, 600],
    )
    assert.equal((await admin(stats + scope + '&actor=20002')).total.net, 0)
    assert.equal((await admin(stats + scope + '&departmentId=' + randomUUID())).total.shifts, 0)
    assert.equal((await admin(stats + '?windowId=' + windowId)).total.signed, 0)
    assert.ok(!JSON.stringify(result).includes(billId))
    assert.ok(!JSON.stringify(result).includes(patient.number))
    assert.ok(await find('未日结'))
    const closing = await db.closing.create({
      data: { actor: '20001', windowId, windowName: w.name, day, net: 1100 },
    })
    assert.ok(await find('日结差异'))
    await db.closing.update({ where: { id: closing.id }, data: { net: 1200 } })
    assert.equal(await find('日结差异'), undefined)
    assert.equal(await find('未日结'), undefined)
  })
  step(2)
  await t.test('班结差额与异常交接合并，审批与确认缺勤沿用版本校验及审批权限', async () => {
    assert.ok(await find('未班结'))
    const v = await a('/outpatient/window-closing?id=' + first.id + '&version=3')
    await post(a, 'shiftSettle', {
      id: first.id,
      expectedVersion: 3,
      stamp: v.stamp,
      cash: 1100,
      toId: second.id,
      reason: '核对少款',
    })
    assert.equal(await find('未班结'), undefined)
    assert.equal((await report()).total.discrepancies, 1)
    assert.equal((await find('现金差异'))?.reviewDay, next)
    assert.equal((await report()).total.net, 1800)
    assert.equal((await read()).filter((r) => ['现金差异', '交接异常'].includes(r.type)).length, 1)
    assert.ok(
      (await admin(alerts + '?windowId=' + windowId)).alerts.some(
        (r: Row) => r.type === '现金差异',
      ),
    )
    step(4)
    await deny('异常交班审批', '发布排班')
    assert.equal((await find('现金差异'))?.action, undefined)
    assert.equal((await find('过班未签到'))?.action, undefined)
    await deny()
    for (const type of ['现金差异', '过班未签到']) {
      const action = (await find(type))?.action
      assert.ok(action)
      const { command, ...ref } = action
      const payload = { ...ref, reason: '已核实' }
      await post(admin, command, payload)
      await post(admin, command, payload, 409)
    }
    assert.equal((await find('现金差异'))?.status, '已处理')
    assert.equal((await find('缺勤'))?.status, '已处理')
    assert.equal((await report()).total.absent, 1)
  })
  await t.test('超时签退后预警消失，提前签退保留提醒，工号筛选不误报主岗空缺', async () => {
    assert.ok(await find('超时未签退'))
    const current = await db.cashWindowSchedule.findUniqueOrThrow({ where: { id: first.id } })
    await post(a, 'shiftOut', { id: first.id, expectedVersion: current.version })
    assert.equal(await find('超时未签退'), undefined)
    const third = await plan('20001', next, '00:10', '00:16')
    await post(admin, 'shiftPublish', { items: [third] })
    step(4)
    await post(a, 'shiftIn', { id: third.id, expectedVersion: 2 })
    await post(a, 'shiftOut', { id: third.id, expectedVersion: 3, reason: '提前离岗测试' })
    assert.equal((await find('提前签退'))?.status, '提醒')
    assert.equal((await report()).total.early, 1)
    assert.ok(await find('主岗空缺'))
    const filtered = await admin(alerts + scope + '&actor=20001')
    assert.ok(!filtered.alerts.some((r: Row) => ['主岗空缺', '缺勤'].includes(r.type)))
  })
  await t.test('历史无班次的窗口退款仍计入营业日净额', async () => {
    await db.payment.create({
      data: {
        windowId,
        windowName: w.name,
        billId,
        actor: '20002',
        kind: '退款',
        channel: '现金',
        day: next,
        amount: 300,
        ticket: randomUUID(),
      },
    })
    const { total } = await report()
    assert.equal(total.net, 1500)
    assert.equal(total.refunds, 1)
    assert.equal(total.refunded, 300)
  })
})
