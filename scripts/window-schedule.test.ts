import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('7.1 收费窗口排班基础', async (t) => {
  const { db, session } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  const { checkTransition } = await import('../apps/api/src/modules/operations/window-schedule')
  await seedOutpatient(db)
  const admin = await session('10001')
  const cashier = await session('20001')
  const head = await session('10023')
  const doctor = await session('10021')
  const nurse = await session('10022')
  const w = await db.cashWindow.findUniqueOrThrow({
    where: { name: '门诊一号窗口' },
    include: { staff: true },
  })
  const windowId = w.id
  const cashierId = w.staff.find((u) => u.login === '20001')!.id
  const otherId = w.staff.find((u) => u.login === '20002')!.id
  const createdBy = (await db.user.findUniqueOrThrow({ where: { login: '10001' } })).id
  const control = '/outpatient/actions/windowControl'
  const toggle = { id: windowId, scheduleEnabled: true, expectedVersion: w.version }
  const lookup = (status = 201) =>
    cashier('/cashier/lookup', 'POST', { windowId, query: 'P1001' }, status)
  const update = async (role: string, denied: string[], status = 200) => {
    const ws = await admin('/me')
    return admin(
      '/roles/' + role + '/permissions',
      'PUT',
      { denied, expectedVersion: ws.policyVersions[role] },
      status,
    )
  }
  await t.test('原有角色和账单兼容，默认关闭排班控制', async () => {
    assert.equal(await db.role.count(), 5)
    assert.equal(w.scheduleEnabled, false)
    await lookup()
    assert.ok(await db.payment.count())
    assert.equal(await db.payment.count({ where: { scheduleId: { not: null } } }), 0)
    assert.equal(await db.cashWindowSchedule.count(), 0)
  })
  await t.test('角色权限可配置，撤权立即生效，拒绝跨角色授予及伪造窗口操作', async () => {
    const ws = await admin('/me')
    assert.ok(ws.windowPermissions.includes('收费窗口排班'))
    assert.ok(!ws.permissions.includes('收费窗口排班'))
    assert.deepEqual((await head('/me')).windowPermissions, ['本科室窗口排班'])
    assert.deepEqual((await doctor('/me')).windowPermissions, [])
    assert.deepEqual((await nurse('/me')).windowPermissions, [])
    assert.ok((await cashier('/me')).windowPermissions.includes('上下班签到'))
    for (const actor of [head, doctor, nurse, cashier]) await actor(control, 'POST', toggle, 403)
    await update('医生', ['上下班签到'], 400)
    await update('收费员', ['调班审批'], 400)
    await update('超级管理员', ['收费窗口排班'])
    await admin(control, 'POST', toggle, 403)
    await update('超级管理员', ['收费窗口'])
    await admin(control, 'POST', toggle, 403)
    await update('超级管理员', [])
    assert.equal(
      (await db.cashWindow.findUniqueOrThrow({ where: { id: windowId } })).scheduleEnabled,
      false,
    )
  })
  await t.test('开关使用版本和幂等校验、审计，未排班不能办理业务但可查询个人历史', async () => {
    const key = randomUUID()
    await admin(control, 'POST', toggle, 201, key)
    await admin(control, 'POST', toggle, 201, key)
    await admin(control, 'POST', toggle, 409)
    await lookup(403)
    await cashier('/cashier/history', 'POST', { windowId })
    assert.ok(await db.audit.count({ where: { action: '启用窗口排班控制', target: windowId } }))
    await admin(control, 'POST', {
      ...toggle,
      scheduleEnabled: false,
      expectedVersion: w.version + 1,
    })
    await lookup()
    await admin(control, 'POST', { ...toggle, expectedVersion: w.version + 2 })
  })
  const now = Date.now()
  const data = {
    windowId,
    cashierId,
    createdBy,
    departmentId: w.departmentId,
    shiftName: '早班',
    startAt: new Date(now - 60000),
    endAt: new Date(now + 3600000),
  }
  await db.membership.updateMany({
    where: { userId: { in: [cashierId, otherId] } },
    data: { validFrom: new Date(now - 3600000) },
  })
  const shift = await db.cashWindowSchedule.create({ data })
  const scheduleId = shift.id
  await t.test(
    '拒绝同人跨窗口、同窗口双主岗、任职过期及无窗口授权，允许相邻班次与复核岗',
    async () => {
      const other = await db.cashWindow.create({
        data: {
          name: '测试二号窗口',
          departmentId: w.departmentId,
          staff: { connect: { id: cashierId } },
        },
      })
      const insert = (change: Partial<typeof data>) =>
        db.cashWindowSchedule.create({ data: { ...data, ...change } })
      await assert.rejects(insert({ windowId: other.id }))
      await assert.rejects(insert({ cashierId: otherId }))
      await assert.rejects(insert({ cashierId: otherId, windowId: other.id }))
      await assert.rejects(insert({ startAt: data.endAt }))
      await assert.rejects(
        insert({ startAt: new Date(now - 7200000), endAt: new Date(now - 5400000) }),
      )
      await insert({ startAt: data.endAt, endAt: new Date(now + 7200000) })
      const review = await db.cashWindowSchedule.create({
        data: { ...data, cashierId: otherId, position: 'REVIEW' },
      })
      await db.cashWindowSchedule.update({
        where: { id: review.id },
        data: { status: 'CANCELLED' },
      })
      await assert.rejects(
        db.cashWindowSchedule.update({ where: { id: review.id }, data: { status: 'PUBLISHED' } }),
      )
      await db.cashWindowSchedule.create({
        data: { ...data, cashierId: otherId, position: 'REVIEW' },
      })
      const night = await db.cashierShiftTemplate.create({
        data: { name: '夜班', startMinute: 1200, endMinute: 480 },
      })
      assert.equal(night.active, true)
      await assert.rejects(
        db.cashierShiftTemplate.create({ data: { name: '无效', startMinute: 90, endMinute: 90 } }),
      )
    },
  )
  await t.test('状态流转、签到权限及岗位校验，收费流水关联当班记录', async () => {
    checkTransition('DRAFT', 'PUBLISHED', 'WAITING')
    assert.throws(() => checkTransition('CANCELLED', 'IN_PROGRESS', 'ON_DUTY'))
    assert.throws(() => checkTransition('PUBLISHED', 'IN_PROGRESS', 'WAITING'))
    await lookup(403)
    const where = { id: scheduleId }
    await assert.rejects(
      db.cashWindowSchedule.update({ where, data: { status: 'IN_PROGRESS', duty: 'ON_DUTY' } }),
    )
    await db.cashWindowSchedule.update({
      where,
      data: { status: 'PUBLISHED', publishedAt: new Date() },
    })
    await assert.rejects(
      db.cashWindowSchedule.update({ where, data: { status: 'EXCEPTION', duty: 'SIGNED_OUT' } }),
    )
    await lookup(403)
    await db.cashWindowSchedule.update({ where, data: { status: 'IN_PROGRESS', duty: 'AWAY' } })
    await lookup(403)
    await db.cashWindowSchedule.update({ where, data: { duty: 'ON_DUTY' } })
    await assert.rejects(
      db.cashWindowSchedule.update({ where, data: { startAt: new Date(now - 30000) } }),
    )
    await admin(
      '/outpatient/actions/window',
      'POST',
      {
        id: windowId,
        name: w.name,
        active: false,
        staff: [],
        dept: 'heart',
        expectedVersion: w.version + 3,
      },
      409,
    )
    await admin(
      '/outpatient/actions/window',
      'POST',
      {
        id: windowId,
        name: w.name,
        active: true,
        staff: ['20002'],
        dept: 'heart',
        expectedVersion: w.version + 3,
      },
      409,
    )
    await lookup()
    const denied = (await admin('/me')).denied['收费员']
    await update('收费员', [...denied, '上下班签到'])
    await lookup(403)
    await update('收费员', denied)
    await lookup()
    await admin(
      control,
      'POST',
      { ...toggle, scheduleEnabled: false, expectedVersion: w.version + 3 },
      409,
    )
    const patient = await db.patient.findFirstOrThrow({ where: { number: 'P1001' } })
    const bill = await db.bill.create({
      data: {
        number: 'SF71',
        departmentId: w.departmentId,
        patientId: patient.id,
        status: '待缴费',
        amount: 1200,
        lines: [{ quantity: 1, price: 1200, name: '模拟挂号' }],
      },
    })
    const order = { windowId, query: patient.number, id: bill.id }
    await cashier('/cashier/claim', 'POST', order)
    assert.equal(
      (await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).claimScheduleId,
      scheduleId,
    )
    await cashier('/cashier/pay', 'POST', { ...order, channel: '现金', amount: 1200 })
    assert.equal(
      (await db.payment.findFirstOrThrow({ where: { billId: bill.id } })).scheduleId,
      scheduleId,
    )
    assert.equal(
      (await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).claimScheduleId,
      null,
    )
  })
  await t.test('签到、交班和班结不能重复，账目不符拒绝写入', async () => {
    const attendance = { scheduleId, event: 'SIGN_IN' as const, requestId: randomUUID() }
    await db.cashierAttendance.create({ data: attendance })
    await assert.rejects(
      db.cashierAttendance.create({ data: { ...attendance, requestId: randomUUID() } }),
    )
    await db.cashierShiftRequest.create({
      data: { scheduleId, applicantId: cashierId, kind: 'LEAVE', reason: '模拟请假' },
    })
    const handover = { fromScheduleId: scheduleId }
    await db.cashierHandover.create({ data: handover })
    await assert.rejects(db.cashierHandover.create({ data: handover }))
    const balance = {
      scheduleId,
      received: 1200,
      refunded: 0,
      net: 1200,
      expectedCash: 1200,
      actualCash: 1200,
      difference: 0,
      snapshot: { day: '模拟' },
    }
    await assert.rejects(db.cashierShiftClosing.create({ data: { ...balance, net: 0 } }))
    await db.cashierShiftClosing.create({ data: balance })
    await assert.rejects(db.cashierShiftClosing.create({ data: balance }))
  })
})
