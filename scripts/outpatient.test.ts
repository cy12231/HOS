import test from 'node:test'
import assert from 'node:assert/strict'
import { testHospital } from './test-hospital'

test('四个院内工作台 · 门诊联动', async (t) => {
  const { db, session, localDay } = await testHospital(t)
  const [admin, head, doctor, nurse, other] = await Promise.all([
    session('10001'),
    session('10023'),
    session('10021'),
    session('10022'),
    session('10032'),
  ])
  const day = localDay(),
    tomorrow = localDay(new Date(Date.now() + 86400000)),
    prefix = '/outpatient/actions/'
  const patient = await db.patient.findFirstOrThrow({ where: { number: 'P1001' } })
  const dept = await db.department.findUniqueOrThrow({ where: { code: 'heart' } })
  const doc = await db.user.findUniqueOrThrow({ where: { login: '10021' } })
  const charge = {
    code: 'G01',
    name: '测试挂号',
    active: true,
    price: 1000,
    kind: '挂号费',
    unit: '次',
  }
  await t.test('管理员维护项目、窗口和脱敏档案', async () => {
    await admin(prefix + 'price', 'POST', charge)
    await admin(prefix + 'price', 'POST', {
      ...charge,
      kind: '药品费',
      name: '模拟药品 10毫升',
      code: 'P01',
      unit: '盒',
      price: 1200,
    })
    await admin(prefix + 'price', 'POST', {
      ...charge,
      kind: '检查费',
      name: '模拟检查',
      code: 'E01',
      price: 500,
    })
    await admin(prefix + 'price', 'POST', {
      ...charge,
      kind: '护理费',
      name: '模拟护理',
      code: 'N01',
      price: 800,
    })
    await doctor(prefix + 'price', 'POST', charge, 403)
    await admin('/users', 'POST', {
      name: '模拟收费员',
      login: '20001',
      password: '123456',
      phone: '',
      role: '收费员',
      departments: ['heart'],
      active: true,
    })
    await admin(
      prefix + 'window',
      'POST',
      { name: '一号窗口', active: true, staff: ['20001'], dept: 'lung' },
      409,
    )
    const cashier = await session('20001')
    assert.ok((await cashier('/me')).permissions.includes('患者查档'))
    assert.deepEqual(await cashier('/cashier/windows'), [])
    await admin(
      prefix + 'window',
      'POST',
      { name: '一号窗口', active: true, staff: [], dept: 'heart' },
      400,
    )
    await admin(prefix + 'window', 'POST', {
      name: '一号窗口',
      active: true,
      staff: ['20001'],
      dept: 'heart',
    })
    const window = (await admin('/outpatient/windows')).list[0]
    assert.equal(window.staff[0].login, '20001')
    const lookup = { windowId: window.id, query: patient.number }
    assert.equal((await cashier('/cashier/lookup', 'POST', lookup)).patient.number, patient.number)
    const config = {
      name: window.name,
      id: window.id,
      dept: 'heart',
      expectedVersion: window.version,
    }
    await admin(prefix + 'window', 'POST', { ...config, active: true, staff: [] }, 400)
    assert.equal((await cashier('/cashier/windows'))[0].id, window.id)
    await admin(prefix + 'window', 'POST', { ...config, active: false, staff: [] })
    assert.deepEqual(await cashier('/cashier/windows'), [])
    await cashier('/cashier/lookup', 'POST', lookup, 404)
    await admin(prefix + 'window', 'POST', {
      ...config,
      expectedVersion: window.version + 1,
      active: true,
      staff: ['20001'],
    })
    assert.equal((await cashier('/cashier/windows'))[0].id, window.id)
    assert.equal((await cashier('/cashier/lookup', 'POST', lookup)).patient.number, patient.number)
    const result = await admin('/outpatient/registry', 'POST', { patientNo: patient.number })
    assert.notEqual(result.name, patient.name)
    assert.equal(result.account, null)
    await admin(prefix + 'review', 'POST', { id: patient.id, decision: '资料已核对' })
    await db.portalAccount.create({ data: { patientId: patient.id } })
    await admin(prefix + 'review', 'POST', { id: patient.id, active: false, expectedVersion: 1 })
    assert.equal(
      (await admin('/outpatient/registry', 'POST', { patientNo: patient.number })).account.active,
      false,
    )
    await head('/outpatient/registry', 'POST', { patientNo: patient.number }, 403)
    await nurse('/outpatient/finance', 'GET', undefined, 403)
  })
  const item = await db.chargeItem.findUniqueOrThrow({ where: { code: 'G01' } })
  const shift = await head('/schedules', 'POST', { staff: '10021', day: tomorrow, period: '中班' })
  const slotData = {
    shiftId: shift.id,
    itemId: item.id,
    room: '301',
    start: '08:00',
    end: '11:00',
    capacity: 2,
  }
  const slot = await head(prefix + 'slot', 'POST', slotData)
  await t.test('排班不能直接预约，跨科、重叠、越界和重复变更被拒绝', async () => {
    await other(prefix + 'slot', 'POST', slotData, 404)
    await head(prefix + 'slot', 'POST', slotData, 409)
    await head(prefix + 'slot', 'POST', { ...slotData, start: '07:00' }, 400)
    await head(prefix + 'source', 'POST', { id: slot.id, action: '发布', expectedVersion: 1 })
    await head(prefix + 'source', 'POST', { id: slot.id, action: '暂停', expectedVersion: 1 }, 409)
    await head('/schedules/' + shift.id, 'DELETE', { expectedVersion: 1 }, 409)
    assert.equal((await doctor('/outpatient/slots?day=' + tomorrow)).items[0].remaining, 2)
    assert.equal((await other('/outpatient/slots?day=' + tomorrow)).items.length, 0)
  })
  // 隔离测试库模拟上游挂号和付款结果。管理员、主任、医生和护士均无收款接口。
  async function fixture(slotId: string, number: string) {
    const r = await db.registration.create({
      data: {
        number,
        slotId,
        patientId: patient.id,
        activeKey: patient.id + slotId,
        status: '待就诊',
        expiresAt: new Date(),
      },
    })
    const bill = await db.bill.create({
      data: {
        number: 'B' + number,
        patientId: patient.id,
        registrationId: r.id,
        amount: 1000,
        departmentId: dept.id,
        status: '已缴费',
        lines: [],
      },
    })
    return { r, bill }
  }
  await t.test('停诊产生待退款和通知，不改写已缴金额', async () => {
    const { r, bill } = await fixture(slot.id, 'G002')
    await head(prefix + 'source', 'POST', { id: slot.id, action: '停诊', expectedVersion: 2 })
    assert.equal(
      (await db.registration.findUniqueOrThrow({ where: { id: r.id } })).status,
      '已取消',
    )
    assert.equal((await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).status, '待退款')
    assert.equal((await admin('/outpatient/finance')).pending.length, 1)
  })
  const s = await db.clinicSlot.create({
    data: {
      day,
      start: '00:00',
      end: '23:59',
      doctorId: doc.id,
      departmentId: dept.id,
      itemId: item.id,
      feeName: item.name,
      fee: item.price,
      capacity: 1,
      room: '301',
      status: '已发布',
    },
  })
  const { r, bill } = await fixture(s.id, 'G001')
  const body = { id: r.id, number: r.number }
  const w = await db.cashWindow.findFirstOrThrow()
  await db.payment.create({
    data: {
      day,
      billId: bill.id,
      actor: '20001',
      kind: '收费',
      amount: bill.amount,
      channel: '现金',
      windowId: w.id,
      windowName: w.name,
      ticket: 'MOCK001',
    },
  })
  assert.equal((await admin('/outpatient/summary')).net, 1000)
  await nurse(prefix + 'checkin', 'POST', body, 403)
  await head(prefix + 'qualify', 'POST', {
    login: '10022',
    triage: true,
    examAllowed: true,
    expectedVersion: 1,
  })
  await db.bill.update({ where: { id: bill.id }, data: { status: '待缴费' } })
  await nurse(prefix + 'checkin', 'POST', body, 409)
  await db.bill.update({ where: { id: bill.id }, data: { status: '已缴费' } })
  const registered = await nurse(prefix + 'checkin', 'POST', body, 201, 'unique-checkin')
  const number = registered.id
  const base = '/encounters/' + number + '/'
  await t.test('护士报到与护理分工独立，医生叫号及接诊', async () => {
    assert.deepEqual(
      await nurse(prefix + 'checkin', 'POST', body, 201, 'unique-checkin'),
      registered,
    )
    await nurse(prefix + 'checkin', 'POST', body, 409)
    await nurse('/encounters/' + number, 'GET', undefined, 404)
    await head('/outpatient/assign', 'POST', { number, login: '10022' })
    assert.equal((await nurse('/encounters/' + number)).queueNo, 1)
    await doctor(prefix + 'encounter', 'POST', { number, action: '叫号' })
    await doctor(prefix + 'encounter', 'POST', { number, action: '叫号' })
    await doctor(base + 'start', 'POST', {})
    await doctor(prefix + 'encounter', 'POST', { number, action: '退号', reason: '测试' }, 409)
  })
  await t.test('病历发布、撤回、检查执行和报告发布', async () => {
    await doctor(base + 'records', 'POST', {
      expectedVersion: 0,
      complaint: '测试',
      diagnosis: '测试',
      submitted: true,
    })
    await doctor(prefix + 'record', 'POST', { number, version: 1, action: '发布' })
    assert.equal((await doctor(base + 'records')).items[0].publication, '已发布')
    await doctor(prefix + 'record', 'POST', { number, version: 1, action: '撤回', reason: '更正' })
    assert.equal((await doctor(base + 'records')).items[0].publication, '已撤回')
    const exam = await doctor(base + 'exam-requests', 'POST', {
      item: 'E01:1',
      category: '检查',
      purpose: '测试',
    })
    const action = { id: exam.id, expectedVersion: 1, action: '执行', text: '测试完成' }
    await nurse(prefix + 'exam', 'POST', action, 409)
    await db.bill.update({ where: { entryId: exam.id }, data: { status: '已缴费' } })
    await nurse(prefix + 'exam', 'POST', action)
    await doctor(prefix + 'report', 'POST', {
      ...action,
      expectedVersion: 2,
      action: '发布',
      text: '模拟报告',
    })
    await doctor(prefix + 'report', 'POST', {
      ...action,
      expectedVersion: 3,
      action: '撤回',
      text: '测试撤回',
    })
  })
  await t.test('价目快照、医嘱缴费、结束就诊约束', async () => {
    const items = [{ item: 'P01:1', quantity: 2, directions: '模拟' }]
    const rx = await doctor(base + 'prescriptions', 'POST', { items })
    await admin(prefix + 'price', 'POST', {
      ...charge,
      code: 'P01',
      kind: '药品费',
      expectedVersion: 1,
      price: 2000,
    })
    assert.equal((await db.bill.findUniqueOrThrow({ where: { entryId: rx.id } })).amount, 2400)
    await doctor(base + 'prescriptions', 'POST', { items }, 409)
    const order = await doctor(base + 'orders', 'POST', { content: '模拟护理', item: 'N01:1' })
    await nurse(
      '/orders/' + order.id + '/executions',
      'POST',
      {
        expectedVersion: 1,
        executionUnitId: order.id,
        encounter: number,
        performedAt: new Date().toISOString(),
        result: '测试',
      },
      409,
    )
    await doctor(prefix + 'encounter', 'POST', { number, action: '完成' })
    await doctor(base + 'orders', 'POST', { content: '模拟护理' }, 409)
    assert.equal(
      (await db.registration.findUniqueOrThrow({ where: { id: r.id } })).status,
      '已完成',
    )
  })
})

test('模拟门诊数据按日幂等，仅限演示库', async (t) => {
  const { db } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  assert.equal(await seedOutpatient(db), await seedOutpatient(db))
  assert.equal(await db.registration.count(), 1)
  assert.equal(await db.payment.count(), 1)
})
