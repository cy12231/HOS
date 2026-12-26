import assert from 'node:assert/strict'
import test from 'node:test'
import { testHospital } from './test-hospital'

test('7.2 收费窗口管理', async (t) => {
  const { db, session, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const admin = await session('10001'),
    cashier = await session('20001'),
    director = await session('10023')
  const action = '/outpatient/actions/window'
  const base = {
    name: '夜间窗口',
    code: 'ck-702',
    location: '门诊二楼',
    serviceType: '急诊收费窗口',
    serviceHours: '20:00-08:00',
    dept: 'heart',
    staff: ['20001', '20002'],
    active: true,
  }
  const { id } = await admin(action, 'POST', base)
  const get = async () =>
    (await admin('/outpatient/windows')).list.find((w: { id: string }) => w.id === id)
  const update = { ...base, id, expectedVersion: 1 }
  const stop = { ...update, active: false, staff: [] }
  const remove = { ...update, staff: ['20002'] }
  const account = {
    active: false,
    departments: ['heart'],
    name: '陈悦',
    phone: '',
    role: '收费员',
    expectedVersion: 1,
  }
  const w = await db.cashWindow.findUniqueOrThrow({ where: { id } })
  const who = await db.user.findUniqueOrThrow({ where: { login: '20001' } })
  const other = await db.user.findUniqueOrThrow({ where: { login: '20002' } })
  const adminId = (await db.user.findUniqueOrThrow({ where: { login: '10001' } })).id
  const dept = w.departmentId
  await t.test('跨日服务和收银端展示，拒绝重复编号、非法时段、越权及跨科授权', async () => {
    const current = await get()
    assert.equal(current.code, 'CK-702')
    assert.equal(current.serviceType, base.serviceType)
    const shown = (await cashier('/cashier/windows')).find((row: { id: string }) => row.id === id)
    assert.equal(shown.location, base.location)
    assert.equal(shown.serviceHours, base.serviceHours)
    assert.equal(shown.staff, undefined)
    await admin(action, 'POST', { ...base, name: '新窗口', code: 'CK-702' }, 409)
    await admin(action, 'POST', { ...update, code: 'ck-001' }, 409)
    for (const change of [
      { staff: ['20001', '20001'] },
      { code: '  ' },
      { code: 'XX 11' },
      { serviceHours: '25:00-08:00' },
      { serviceHours: '00:00-00:00' },
      { serviceType: '未知' },
      { scheduleEnabled: true },
    ])
      await admin(action, 'POST', { ...update, ...change }, 400)
    await admin(action, 'POST', { ...update, dept: 'lung' }, 409)
    await admin(action, 'POST', { ...update, staff: ['10021'] }, 409)
    await director(action, 'POST', stop, 403)
    await cashier('/outpatient/windows', 'GET', undefined, 403)
  })
  const today = localDay()
  const path = '/outpatient/window-shifts?windowId=' + id + '&day=' + today
  const now = Date.now()
  await db.membership.updateMany({
    where: { userId: { in: [who.id, other.id] } },
    data: { validFrom: new Date(now - 86400000) },
  })
  const shift = {
    windowId: id,
    departmentId: dept,
    cashierId: who.id,
    createdBy: adminId,
    shiftName: '夜班',
    startAt: new Date(now - 60000),
    endAt: new Date(now + 3600000),
  }
  const s = await db.cashWindowSchedule.create({ data: shift })
  const where = { id: s.id }
  await t.test('草稿仅在排班明细，已发布待签到与实际在岗分开，权限即时生效', async () => {
    assert.deepEqual((await get()).schedules, [])
    assert.equal((await admin(path))[0].status, 'DRAFT')
    await cashier(path, 'GET', undefined, 403)
    await admin(path.replace(today, '2026-02-30'), 'GET', undefined, 400)
    await db.cashWindowSchedule.update({ where, data: { status: 'PUBLISHED' } })
    assert.equal((await get()).schedules[0].duty, 'WAITING')
    await db.cashWindowSchedule.update({ where, data: { status: 'IN_PROGRESS', duty: 'ON_DUTY' } })
    assert.equal((await get()).schedules[0].member.user.login, '20001')
    assert.equal((await get()).schedules[0].duty, 'ON_DUTY')
    const policy = async (denied: string[]) =>
      admin('/roles/超级管理员/permissions', 'PUT', {
        denied,
        expectedVersion: (await admin('/me')).policyVersions['超级管理员'],
      })
    await policy(['在岗监管'])
    assert.equal((await get()).schedules, undefined)
    assert.equal((await admin(path))[0].duty, undefined)
    await policy(['收费窗口排班'])
    await admin(path, 'GET', undefined, 403)
    await policy([])
  })
  await t.test('有排班、待交班或待调班时禁止停窗及撤权，账号不能停用或转岗', async () => {
    await admin(action, 'POST', stop, 409)
    await admin(action, 'POST', remove, 409)
    await admin('/users/20001', 'PATCH', account, 409)
    await admin('/users/20001', 'PATCH', { ...account, active: true, role: '护士' }, 409)
    await db.cashWindowSchedule.update({ where, data: { status: 'COMPLETED', duty: 'SIGNED_OUT' } })
    const h = await db.cashierHandover.create({ data: { fromScheduleId: s.id } })
    await admin(action, 'POST', stop, 409)
    await db.cashierHandover.update({ where: { id: h.id }, data: { status: 'CONFIRMED' } })
    // 已开始的班次不能申请调班。用同事的未来班次验证待确认的代班人授权不能被撤销。
    const colleague = await session('20002')
    const api = '/outpatient/actions/'
    const future = await admin(api + 'shiftDraft', 'POST', {
      windowId: id,
      login: '20002',
      position: 'PRIMARY',
      name: '夜班',
      days: [localDay(new Date(now + 86400000))],
      start: '21:00',
      end: '22:00',
    })
    await admin(api + 'shiftPublish', 'POST', { items: [{ id: future.id, expectedVersion: 1 }] })
    const req = await colleague(api + 'shiftApply', 'POST', {
      id: future.id,
      expectedVersion: 2,
      kind: 'LEAVE',
      login: '20001',
      reason: '申请同事代班',
    })
    assert.equal(req.status, 'WAITING_PARTNER')
    await admin(action, 'POST', remove, 409)
    await colleague(api + 'shiftWithdraw', 'POST', { id: req.id, expectedVersion: req.version })
    await admin(api + 'shiftCancel', 'POST', {
      id: future.id,
      expectedVersion: 2,
      reason: '测试结束',
    })
  })

  await t.test('认领、待退、未日结拦截，撤权仅检查受影响人员，保留历史流水', async () => {
    const patient = await db.patient.findFirstOrThrow({ where: { number: 'P1001' } })
    const bill = await db.bill.create({
      data: {
        number: 'SF72',
        departmentId: dept,
        patientId: patient.id,
        amount: 100,
        lines: [],
        status: '待缴费',
        claimedBy: '20001',
        claimedWindow: id,
        claimedAt: new Date(),
      },
    })
    await admin(action, 'POST', remove, 409)
    await admin(action, 'POST', stop, 409)
    await db.bill.update({
      where: { id: bill.id },
      data: { status: '已缴费', claimedAt: null, claimedBy: null, claimedWindow: null },
    })
    const ledger = { windowId: id, actor: '20001', windowName: w.name, day: today }
    const refund = await db.refund.create({
      data: {
        windowId: id,
        actor: '20001',
        billId: bill.id,
        quantities: [1],
        amount: 100,
        reason: '测试',
      },
    })
    await admin(action, 'POST', remove, 409)
    await db.refund.update({ where: { id: refund.id }, data: { status: '已驳回' } })
    await db.payment.create({
      data: {
        ...ledger,
        kind: '收费',
        amount: 100,
        channel: '现金',
        ticket: 'PJ72',
        billId: bill.id,
      },
    })
    await admin(action, 'POST', remove, 409)
    await admin(action, 'POST', stop, 409)
    assert.equal((await get()).version, 1)
    await admin(action, 'POST', { ...update, staff: ['20001'], serviceHours: '全天' })
    await admin(action, 'POST', stop, 409)
    await db.closing.create({ data: { ...ledger, net: 100 } })
    await admin(action, 'POST', { ...stop, expectedVersion: 2 })
    assert.equal((await get()).active, false)
    assert.equal(
      (await cashier('/cashier/windows')).some((row: { id: string }) => row.id === id),
      false,
    )
    assert.equal(await db.payment.count({ where: { windowId: id } }), 1)
  })
  await t.test('所有关联窗口解除授权后才能停用账号，停用后不能重新授权', async () => {
    await admin('/users/20001', 'PATCH', account, 409)
    const first = await db.cashWindow.findUniqueOrThrow({ where: { name: '门诊一号窗口' } })
    await admin(action, 'POST', {
      id: first.id,
      name: first.name,
      expectedVersion: first.version,
      active: true,
      staff: ['20002'],
      dept: 'heart',
    })
    await admin('/users/20001', 'PATCH', account)
    await cashier('/me', 'GET', undefined, 401)
    await admin(action, 'POST', { ...update, expectedVersion: 3 }, 409)
    await admin(action, 'POST', { ...remove, expectedVersion: 3 })
    assert.equal((await get()).staff[0].login, '20002')
  })
})
