import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('7.4 收费员签到及在岗管理', async (t) => {
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const base = Date.parse(day + 'T23:55:00+08:00')
  t.mock.timers.enable({ apis: ['Date'], now: base })
  const { db, session, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const admin = await session('10001'),
    cashier = await session('20001'),
    reviewer = await session('20002'),
    head = await session('10023'),
    doctor = await session('10021')
  const next = localDay(new Date(base + 86400000))
  const prefix = '/outpatient/actions/'
  const url = '/outpatient/window-attendance'
  const { id: windowId } = await admin(prefix + 'window', 'POST', {
    name: '夜间测试窗口',
    serviceHours: '全天',
    dept: 'heart',
    active: true,
    staff: ['20001', '20002'],
  })
  const assign = async (
    login: string,
    position: string,
    date: string,
    start: string,
    end: string,
  ) => {
    const { id } = await admin(prefix + 'shiftDraft', 'POST', {
      windowId,
      position,
      login,
      days: [date],
      start,
      end,
      name: '测试班次',
    })
    return { id, expectedVersion: 1 }
  }
  const first = await assign('20001', 'PRIMARY', day, '23:56', '00:06')
  const second = await assign('20002', 'REVIEW', day, '23:56', '00:02')
  const missing = await assign('20002', 'REVIEW', next, '00:02', '00:04')
  const later = await assign('20001', 'PRIMARY', next, '00:06', '00:12')
  const ref = (s: { id: string }, expectedVersion = 2) => ({ id: s.id, expectedVersion })
  const get = async (who: typeof admin, id = first.id) =>
    (await who(url)).rows.find((s: { id: string }) => s.id === id)
  const lookup = (status = 201) =>
    cashier('/cashier/lookup', 'POST', { windowId, query: 'P1001' }, status)
  const events = () => db.cashierAttendance.count({ where: { scheduleId: first.id } })
  const policy = async (role: string, denied: string[]) =>
    admin('/roles/' + role + '/permissions', 'PUT', {
      denied,
      expectedVersion: (await admin('/me')).policyVersions[role],
    })
  await t.test('草稿、关闭排班控制和未到班均不能签到，拦截跨人及越权请求', async () => {
    await cashier(prefix + 'shiftIn', 'POST', first, 404)
    await admin(prefix + 'shiftPublish', 'POST', { items: [first, second, missing, later] })
    await lookup()
    assert.equal((await get(cashier)).label, '未启用排班控制')
    await cashier(prefix + 'shiftIn', 'POST', ref(first), 409)
    await admin(prefix + 'windowControl', 'POST', {
      id: windowId,
      scheduleEnabled: true,
      expectedVersion: 1,
    })
    await lookup(403)
    assert.equal((await get(cashier)).label, '未到班')
    assert.equal((await cashier(url)).rows.length, 1)
    assert.equal(await get(reviewer), undefined)
    for (const user of [doctor, head]) await user(url, 'GET', undefined, 403)
    await admin(prefix + 'shiftIn', 'POST', ref(first), 403)
    await reviewer(prefix + 'shiftIn', 'POST', ref(first), 404)
    await cashier(prefix + 'shiftIn', 'POST', ref(first), 409)
    await cashier(
      prefix + 'shiftIn',
      'POST',
      { ...ref(first), time: new Date().toISOString() },
      400,
    )
    await admin(prefix + 'shiftAbsent', 'POST', { ...ref(first), reason: '未到班' }, 409)
    await policy('超级管理员', ['在岗监管'])
    await admin(url, 'GET', undefined, 403)
    await policy('超级管理员', [])
    assert.equal(await events(), 0)
  })
  await t.test('迟到分钟、重复提交与并发签到只记一次，复核岗不得办理主岗业务', async () => {
    t.mock.timers.tick(3 * 60000)
    const key = randomUUID()
    const post = () => cashier(prefix + 'shiftIn', 'POST', ref(first), 201, key)
    assert.deepEqual(await post(), await post())
    await cashier(prefix + 'shiftIn', 'POST', ref(first), 409)
    const race = await Promise.all(
      [1, 2].map(() => reviewer(prefix + 'shiftIn', 'POST', ref(second), [201, 409])),
    )
    assert.deepEqual(race.sort(), [201, 409])
    assert.equal(await events(), 1)
    const row = await get(admin)
    assert.equal(row.label, '在岗')
    assert.equal(row.lateMinutes, 2)
    await lookup()
    await reviewer('/cashier/lookup', 'POST', { windowId, query: 'P1001' }, 403)
    await reviewer(prefix + 'shiftOut', 'POST', ref(second, 3), 400)
    await reviewer(prefix + 'shiftOut', 'POST', { ...ref(second, 3), reason: '提前离岗' }, 201)
    assert.equal((await get(reviewer, second.id)).earlyMinutes, 4)
    await reviewer(prefix + 'shiftIn', 'POST', ref(second, 4), 409)
  })
  await t.test('暂离必须登记原因，跨午夜返岗，撤销权限后立即拦截', async () => {
    await cashier(prefix + 'shiftLeave', 'POST', ref(first, 3), 400)
    await cashier(prefix + 'shiftLeave', 'POST', { ...ref(first, 3), reason: '临时离开' })
    await lookup(403)
    await cashier(prefix + 'shiftLeave', 'POST', { ...ref(first, 4), reason: '重复' }, 409)
    await cashier(prefix + 'shiftOut', 'POST', { ...ref(first, 4), reason: '暂离中' }, 409)
    const denied = (await admin('/me')).denied['收费员']
    await policy('收费员', [...denied, '上下班签到'])
    await cashier(url, 'GET', undefined, 403)
    await cashier(prefix + 'shiftResume', 'POST', ref(first, 4), 403)
    await policy('收费员', denied)
    t.mock.timers.tick(2 * 60000)
    assert.equal((await get(admin)).label, '暂离')
    await cashier(prefix + 'shiftResume', 'POST', ref(first, 4))
    await lookup()
    assert.equal((await get(cashier)).events.length, 3)
  })
  await t.test('认领订单限制暂离和签退，班次到期阻止收款，释放后才可签退', async () => {
    const patient = await db.patient.findFirstOrThrow({ where: { number: 'P1001' } })
    const w = await db.cashWindow.findUniqueOrThrow({ where: { id: windowId } })
    const bill = await db.bill.create({
      data: {
        patientId: patient.id,
        departmentId: w.departmentId,
        number: 'SF74',
        status: '待缴费',
        amount: 1200,
        lines: [],
      },
    })
    const order = { id: bill.id, windowId, query: patient.number }
    await cashier('/cashier/claim', 'POST', order)
    assert.equal((await get(cashier)).claims, 1)
    await cashier(prefix + 'shiftLeave', 'POST', { ...ref(first, 5), reason: '临时离开' }, 409)
    t.mock.timers.tick(6 * 60000)
    assert.equal((await get(cashier)).label, '超时未签退')
    await lookup(403)
    await cashier('/cashier/pay', 'POST', { ...order, channel: '现金', amount: 1200 }, 403)
    await cashier(prefix + 'shiftIn', 'POST', ref(later), 409)
    await cashier(prefix + 'shiftOut', 'POST', ref(first, 5), 409)
    await cashier(prefix + 'shiftRelease', 'POST', { ...ref(first, 5), count: 2 }, 409)
    assert.equal((await get(cashier)).claims, 1)
    await cashier(prefix + 'shiftRelease', 'POST', { ...ref(first, 5), count: 1 })
    assert.equal((await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).status, '待缴费')
    assert.equal((await get(cashier)).claims, 0)
    await cashier(prefix + 'shiftOut', 'POST', ref(first, 5))
    await cashier(prefix + 'shiftOut', 'POST', ref(first, 6), 409)
    await cashier(prefix + 'shiftIn', 'POST', ref(later))
    await lookup()
    const done = await get(admin)
    assert.equal(done.label, '已签退')
    assert.deepEqual(
      done.events.map((x: { event: string }) => x.event),
      ['SIGN_IN', 'LEAVE', 'RESUME', 'SIGN_OUT'],
    )
    assert.equal(done.events[1].reason, '临时离开')
    assert.equal(done.events[0].time, done.events[1].time)
    const records = await db.cashierAttendance.findMany({
      where: { scheduleId: first.id },
      orderBy: { scheduleVersion: 'asc' },
    })
    assert.deepEqual(
      records.map((e) => e.scheduleVersion),
      [3, 4, 5, 6],
    )
    await assert.rejects(
      db.cashierAttendance.create({
        data: { scheduleId: first.id, event: 'LEAVE', requestId: randomUUID(), scheduleVersion: 4 },
      }),
      { code: 'P2002' },
    )
    assert.ok(
      await db.audit.count({
        where: { target: first.id, action: '收费员下班签退', result: '成功' },
      }),
    )
  })
  await t.test('管理员核实已过未签到班次，登记缺勤不伪造签到签退', async () => {
    assert.equal((await get(admin, missing.id)).label, '已过未签到')
    await reviewer(prefix + 'shiftIn', 'POST', ref(missing), 409)
    await reviewer(prefix + 'shiftAbsent', 'POST', ref(missing), 403)
    await policy('超级管理员', ['发布排班'])
    await admin(prefix + 'shiftAbsent', 'POST', { ...ref(missing), reason: '未到' }, 403)
    await policy('超级管理员', [])
    await admin(prefix + 'shiftAbsent', 'POST', ref(missing), 400)
    await admin(prefix + 'shiftAbsent', 'POST', { ...ref(missing), reason: '核实未到岗' })
    const absent = await get(reviewer, missing.id)
    assert.equal(absent.label, '缺勤')
    assert.equal(absent.signIn, undefined)
    assert.equal(absent.events.length, 1)
    assert.equal(absent.events[0].event, 'ABSENCE')
    assert.equal((await admin(url + '?day=' + day)).rows.length, 2)
  })
})
