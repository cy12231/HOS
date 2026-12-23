import { randomUUID } from 'node:crypto'
import { Duplex } from 'node:stream'
import tls from 'node:tls'
import test from 'node:test'
import assert from 'node:assert/strict'
import { testHospital } from './test-hospital'
test('患者自助与窗口共用号源、账单、退款与日结', async (t) => {
  const { url, session, db, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const cashier = await session('20001'),
    other = await session('20002'),
    doctor = await session('10021')
  const windowId = (await cashier('/cashier/windows'))[0].id
  const post = (action: string, b: Record<string, unknown> = {}, status = 201, who = cashier) =>
    who('/cashier/' + action, 'POST', { windowId, ...b }, status)
  await doctor('/cashier/windows', 'GET', undefined, 403)
  await post('lookup', { query: 'P1001' }, 403, doctor)
  const info = {
    name: '测试新患者',
    birthDate: '2000-01-02',
    sex: '女',
    document: 'a123456',
    documentType: '护照',
    phone: '13812345678',
  }
  await t.test('AC-16～18 建档字段、历史档案、同院复用、跨院隔离与脱敏', async () => {
    const total = await db.patient.count()
    for (const change of [
      { name: '   ' },
      { name: '测\u0085试' },
      { sex: '' },
      { birthDate: '2999-01-01' },
      { birthDate: '2026-02-29' },
      { document: 'A!1234' },
      { phone: '123' },
    ])
      await post('duplicate', { ...info, ...change }, 400)
    assert.equal(await db.patient.count(), total)
    const before = () =>
      Promise.all([
        db.portalAccount.count(),
        db.encounter.count(),
        db.bill.count(),
        db.clinicalEntry.count(),
      ])
    const counts = await before()
    const one = { ...info, name: '吴', document: 'G2000001', phone: '' }
    const result = await post('create', { ...one, proof: (await post('duplicate', one)).proof })
    assert.equal(result.patient.name, '*')
    assert.equal(result.patient.birthYear, '2000')
    assert.equal(result.patient.phone, '')
    assert.ok(!JSON.stringify(result).includes(one.birthDate))
    assert.ok(!JSON.stringify(result).includes(one.document))
    assert.deepEqual((await post('lookup', { query: result.id })).patient, result.patient)
    assert.equal(
      (await post('duplicate', { ...one, document: ' g2000001 ' })).patient.number,
      result.id,
    )
    await post('duplicate', { ...one, name: '姓名冲突' }, 409)
    await db.patient.updateMany({ where: { number: result.id }, data: { birthDate: null } })
    const shared = { ...one, document: 'G2000002', phone: info.phone }
    const duplicate = await post('duplicate', shared)
    assert.equal(duplicate.similar, true)
    await post('create', { ...shared, proof: duplicate.proof }, 409)
    const confirmed = await post('create', {
      ...shared,
      proof: duplicate.proof,
      reason: '已核对不同证件',
    })
    assert.notEqual(confirmed.id, result.id)
    const { docHash } = await import('../apps/api/src/modules/operations/portal-identity')
    const foreign = await db.hospital.create({
      data: {
        name: '异院测试',
        address: '测试',
        notice: '',
        phone: '',
        patients: {
          create: {
            name: info.name,
            number: 'P9000000001',
            sex: info.sex,
            age: null,
            birthDate: info.birthDate,
            documentHash: docHash(info.documentType, info.document),
          },
        },
      },
    })
    try {
      await post('lookup', { query: 'P9000000001' }, 404)
      await post('lookup', { query: info.document, documentType: info.documentType }, 404)
      const check = await post('duplicate', info)
      assert.equal(check.similar, false)
      assert.ok(check.proof && !check.patient)
    } finally {
      await db.patient.deleteMany({ where: { hospitalId: foreign.id } })
      await db.hospital.delete({ where: { id: foreign.id } })
    }
    assert.deepEqual(await before(), counts)
  })
  await t.test('AC-20 建档成功审计写入失败时一并回滚，原请求可重试', async () => {
    const candidate = { ...info, name: '模拟回滚', document: 'B999111', phone: '' }
    const { proof } = await post('duplicate', candidate)
    const key = randomUUID()
    const create = (status: number) =>
      cashier('/cashier/create', 'POST', { windowId, ...candidate, proof }, status, key)
    const count = await db.patient.count()
    await db.$executeRaw`CREATE TRIGGER fail_filing_audit BEFORE INSERT ON audit_logs
      WHEN NEW.result='成功' BEGIN SELECT RAISE(ABORT,'audit rollback test'); END`
    try {
      await create(503)
    } finally {
      await db.$executeRaw`DROP TRIGGER fail_filing_audit`
    }
    assert.equal(await db.patient.count(), count)
    const saved = await create(201)
    assert.equal((await create(201)).id, saved.id)
    assert.equal(await db.patient.count(), count + 1)
  })
  const { proof } = await post('duplicate', info)
  const { patient } = await post('create', { ...info, proof })
  assert.match(patient.number, /^P\d{10}$/)
  assert.equal((await post('create', { ...info, proof })).patient.number, patient.number)
  assert.ok(!JSON.stringify(patient).includes(info.phone))
  await post('activate', { query: patient.number, verified: true, document: info.document }, 403)
  let cookie = '',
    csrf = ''
  async function portal(path: string, b?: unknown, status = b ? 201 : 200) {
    const res = await fetch(url + '/patient/' + path, {
      method: b ? 'POST' : 'GET',
      headers: {
        'idempotency-key': randomUUID(),
        origin: 'http://localhost:3000',
        cookie,
        'content-type': 'application/json',
        'x-csrf-token': csrf,
      },
      body: JSON.stringify(b),
    })
    const json = await res.json()
    assert.equal(res.status, status, path + JSON.stringify(json).slice(0, 170))
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0]!
    if (json.data?.csrf) csrf = json.data.csrf
    return json.data
  }
  await portal('state', undefined, 401)
  await portal('auth/login', { phone: '13800001001', password: '123456' })
  const initial = await portal('state')
  assert.equal(initial.patient.number, 'P1001')
  await t.test('挂号医生独立于号源，草稿不能预约，窗口与患者使用同一份公开信息', async () => {
    const slot = initial.slots[0]
    assert.ok(initial.doctors.some((d: { doctorKey: string }) => d.doctorKey === slot.doctorKey))
    const desk = await post('schedule', { query: 'P1001' })
    assert.deepEqual(desk.doctors, initial.doctors)
    for (const doctor of initial.doctors) {
      assert.deepEqual(Object.keys(doctor).sort(), [
        'dept',
        'doctor',
        'doctorKey',
        'intro',
        'location',
      ])
    }
    const ids = initial.slots.map((s: { id: string }) => s.id)
    await db.clinicSlot.updateMany({ where: { id: { in: ids } }, data: { status: '草稿' } })
    try {
      const empty = await portal('state')
      assert.deepEqual(empty.slots, [])
      assert.deepEqual(empty.doctors, initial.doctors)
      await portal('book', { id: slot.id, version: slot.version }, 404)
    } finally {
      await db.clinicSlot.updateMany({ where: { id: { in: ids } }, data: { status: '已发布' } })
    }
  })
  const visit = await db.encounter.findFirstOrThrow({ where: { patient: { number: 'P1001' } } })
  const version = await db.release.create({
    data: {
      encounterId: visit.id,
      source: visit.id,
      activeKey: visit.id,
      authorId: visit.doctorId,
      version: 1,
      text: '已发布的测试内容',
    },
  })
  assert.equal((await portal('report', { id: version.id })).text, version.text)
  await db.release.update({
    where: { id: version.id },
    data: { activeKey: null, withdrawnAt: new Date() },
  })
  await portal('report', { id: version.id }, 404)
  await portal('reading', { '体温（℃）': '36.5' })
  assert.ok(
    (await portal('state')).readings.some((x: { source: string }) => x.source === '本人填写'),
  )
  const slot = initial.slots.find((s: { day: string }) => s.day !== localDay())
  await portal('book', { id: slot.id, version: slot.version })
  await portal('book', { id: slot.id, version: slot.version }, 409)
  const query = 'P1001'
  const bill = (await post('orders', { query })).bills[0]
  const pay = { id: bill.id, channel: '现金', amount: bill.amount }
  await post('pay', { query, ...pay }, 409)
  await post('claim', { query, id: bill.id })
  await post('pay', { query, ...pay })
  await portal('pay', { ...pay, channel: '微信' }, 409)
  const r = (await portal('state')).registrations.find(
    (x: { bill: { number: string } }) => x.bill.number === bill.number,
  )
  await portal('cancel', { id: r.id })
  await portal('cancel', { id: r.id }, 409)
  const pendingRefund = await db.refund.findFirstOrThrow({ where: { billId: bill.id } })
  assert.equal(pendingRefund.status, '待核验')
  assert.equal(pendingRefund.amount, bill.amount)
  assert.equal(pendingRefund.windowId, windowId)
  await post('review', { id: pendingRefund.id, approve: true }, 403, other)
  const refund = await post('refund', { query, id: bill.id, quantities: [1], reason: '退号' })
  assert.equal(refund.id, pendingRefund.id)
  assert.equal(await db.refund.count({ where: { billId: bill.id } }), 1)
  await post('review', { id: refund.id, approve: true }, 403, other)
  await db.policy.update({ where: { role: 'CASHIER' }, data: { denied: [] } })
  await post('review', { id: refund.id, approve: true }, 403)
  // 模拟原路退款流水写入失败，审批结果与退款金额必须同时回滚。
  await db.$executeRaw`CREATE TRIGGER fail_refund BEFORE INSERT ON payment_events
    WHEN NEW.kind='退款' BEGIN SELECT RAISE(ABORT,'refund rollback test'); END`
  try {
    await post('review', { id: refund.id, approve: true }, 503, other)
  } finally {
    await db.$executeRaw`DROP TRIGGER fail_refund`
  }
  assert.equal((await db.refund.findUniqueOrThrow({ where: { id: refund.id } })).status, '待审核')
  assert.equal(await db.payment.count({ where: { billId: bill.id, kind: '退款' } }), 0)
  await post('review', { id: refund.id, approve: true }, 201, other)
  const day = localDay(),
    closing = await post('closing')
  await post('close', { day, stamp: closing.stamps[day], cash: 0 }, 409)
  await post('close', { day, stamp: closing.stamps[day], cash: bill.amount })
  const receipts = (await post('tickets')).payments
  assert.equal(receipts.length, 1)
  assert.deepEqual(
    (await post('history', { keyword: receipts[0].number.toLowerCase() })).payments,
    receipts,
  )
  const now = await portal('state')
  assert.equal(now.payments.filter((x: { number: string }) => x.number === bill.number).length, 2)
  await portal('print', { id: now.payments[0].id })
  await portal('logout', {})
  await portal('state', undefined, 401)
  const issueActivation = () =>
    post('activate', { query: patient.number, verified: true, document: info.document })
  const { registrationPatient } = await import('../apps/api/src/modules/operations/portal-identity')
  const invalid = (activation: string) =>
    assert.rejects(
      db.$transaction((tx) => registrationPatient(tx, { number: patient.number, activation }, '')),
      { status: 409 },
    )
  const old = await issueActivation()
  const replaced = await issueActivation()
  await invalid(old.code)
  await db.activation.updateMany({
    where: { patient: { number: patient.number } },
    data: { expiresAt: new Date(Date.now() - 1000) },
  })
  await invalid(replaced.code)
  const { code: activation } = await post('activate', {
    query: patient.number,
    verified: true,
    document: info.document,
  })
  const phone = '13900001001'
  let code = ''
  const log = console.info
  try {
    console.info = (s: string) => {
      code = s.match(/验证码 (\d+)/)?.[1] ?? ''
    }
    await portal('auth/code', { phone })
  } finally {
    console.info = log
  }
  await portal('auth/register', {
    number: patient.number,
    activation,
    phone,
    code,
    password: '123456',
    confirm: '123456',
  })
  await invalid(activation)
  const fresh = await portal('state')
  assert.equal(fresh.history.length, 0)
  await portal('print', { id: now.payments[0].id }, 404)
  const free = fresh.slots[0]
  await portal('book', { id: free.id, version: free.version })
  const own = (await portal('state')).bills[0]
  await portal('pay', { id: own.id, channel: '微信', amount: own.amount })
  await portal('pay', { id: own.id, channel: '微信', amount: own.amount }, 409)
  assert.equal((await post('tickets')).payments.length, 1)
  const registered = (await portal('state')).registrations[0]
  if (
    registered.slot.day === localDay() &&
    Date.now() < Date.parse(localDay() + 'T23:59:00+08:00')
  ) {
    await portal('checkin', { id: registered.id })
    await portal('checkin', { id: registered.id }, 409)
    assert.equal(await db.encounter.count({ where: { registrationId: registered.id } }), 1)
  }
  await t.test('AC-29 零元号免付、未来预约不排队、爽约只释放一次', async () => {
    const { doctorId, departmentId, itemId } = await db.clinicSlot.findUniqueOrThrow({
      where: { id: free.id },
    })
    const slot = await db.clinicSlot.create({
      data: {
        doctorId,
        departmentId,
        itemId,
        day: localDay(new Date(Date.now() + 2 * 86400000)),
        start: '09:00',
        end: '10:00',
        capacity: 1,
        room: '测试',
        feeName: '测试免缴',
        fee: 0,
        status: '已发布',
      },
    })
    const booking = await portal('book', { id: slot.id, version: slot.version })
    const row = await db.registration.findUniqueOrThrow({
      where: { number: booking.id },
      include: { bill: true, encounter: true },
    })
    assert.equal(row.status, '待就诊')
    assert.equal(row.bill?.status, '免缴')
    assert.equal(row.encounter, null)
    const { expire } = await import('../apps/api/src/modules/operations/registration')
    for (let i = 0; i < 2; i++)
      await db.$transaction((tx) =>
        expire(tx, row.patientId, new Date(slot.day + 'T23:59:59+08:00')),
      )
    const missed = await db.registration.findUniqueOrThrow({ where: { id: row.id } })
    assert.equal(missed.reason, '爽约')
    assert.equal(missed.activeKey, null)
    assert.equal(await db.audit.count({ where: { target: booking.id, action: '登记爽约' } }), 1)
    assert.equal(await db.refund.count({ where: { billId: row.bill!.id } }), 0)
  })
  const oldCookie = cookie
  await portal('password', { old: '123456', password: 'abcdef', confirm: 'abcdef' })
  cookie = oldCookie
  await portal('state', undefined, 401)
  await portal('auth/login', { phone, password: 'abcdef' })
  await db.portalAccount.updateMany({ data: { active: false } })
  await portal('state', undefined, 401)
})

test('患者注册、邮箱登录、密码重置与换绑', async (t) => {
  const { url, db } = await testHospital(t)
  const { fingerprint } = await import('../apps/api/src/modules/operations/portal-key')
  const { emailIdentity, sendEmailCode } =
    await import('../apps/api/src/modules/operations/patient-email')
  const email = 'Patient.one+hos@Example.com',
    password = 'abc123',
    number = 'P1002',
    activation = 'E93DDA2A20CB2275'
  const p = await db.patient.findFirstOrThrow({ where: { number } })
  await db.activation.create({
    data: {
      patientId: p.id,
      digest: fingerprint('激活', activation),
      expiresAt: new Date(Date.now() + 600000),
    },
  })
  let cookie = '',
    csrf = ''
  async function call(action: string, body?: object, status = body ? 201 : 200) {
    const response = await fetch(url + '/patient/' + action, {
      method: body ? 'POST' : 'GET',
      headers: {
        cookie,
        'x-csrf-token': csrf,
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    const payload = await response.json()
    assert.equal(response.status, status, action + ' ' + (payload.message ?? ''))
    if (response.headers.get('set-cookie'))
      cookie = response.headers.get('set-cookie')!.split(';')[0]!
    if (payload.data?.csrf) csrf = payload.data.csrf
    return payload.data
  }
  // 测试进程只使用模拟通道，不触发真实邮件投递。
  const saved = { key: process.env.HOS_RESEND_API_KEY, from: process.env.HOS_EMAIL_FROM }
  process.env.HOS_RESEND_API_KEY = ''
  process.env.HOS_EMAIL_FROM = ''
  t.after(() => {
    if (saved.key === undefined) delete process.env.HOS_RESEND_API_KEY
    else process.env.HOS_RESEND_API_KEY = saved.key
    if (saved.from === undefined) delete process.env.HOS_EMAIL_FROM
    else process.env.HOS_EMAIL_FROM = saved.from
  })
  async function issue(target: string, purpose: string) {
    let code = ''
    const log = console.info
    try {
      console.info = (text: string) => {
        code = text.match(/验证码 (\d{6})/)?.[1] ?? ''
      }
      const result = await call(
        'auth/code',
        target.includes('@') ? { email: target, purpose } : { phone: target },
      )
      assert.match(code, /^\d{6}$/)
      assert.ok(!JSON.stringify(result).includes(code))
      return code
    } finally {
      console.info = log
    }
  }
  await t.test('手机号和邮箱可直接注册，旧档案和激活凭证保持独立', async () => {
    const count = await db.patient.count()
    const info = { name: '自助用户', sex: '女', birthDate: '1999-08-06' }
    for (const target of ['13900003301', 'direct@example.com']) {
      const channel = target.includes('@') ? { email: target } : { phone: target }
      const credentials = { ...channel, password, confirm: password }
      await call('auth/register', credentials, 400)
      const code = await issue(target, 'register')
      await call('auth/register', { ...credentials, code, patientId: p.id }, 400)
      await call('auth/register', { ...credentials, code })
      const fresh = await call('state')
      assert.match(fresh.patient.number, /^P\d{10}$/)
      assert.equal(fresh.patient.age, null)
      assert.equal(fresh.patient.document, '')
      assert.deepEqual(fresh.history, [])
      assert.deepEqual(fresh.bills, [])
      await call('identity', { ...info, birthDate: '2001-02-29' }, 400)
      await call('identity', info)
      await call('identity', { ...info, name: '改名' }, 409)
      await call('logout', {})
      await call('auth/login', { ...channel, password })
      const updated = await call('state')
      assert.equal(updated.patient.number, fresh.patient.number)
      assert.equal(updated.patient.name, info.name)
      assert.equal(updated.patient.birthDate, info.birthDate)
      await call('logout', {})
      await call('auth/register', { ...credentials, code: await issue(target, 'register') }, 409)
    }
    for (const link of [{ number }, { activation }, { number: 'P9999', activation }]) {
      const phone =
        '1390000330' + (Object.keys(link).length === 2 ? '4' : 'number' in link ? '2' : '3')
      await call(
        'auth/register',
        { phone, password, confirm: password, code: await issue(phone, 'register'), ...link },
        Object.keys(link).length === 2 ? 409 : 400,
      )
    }
    assert.equal(await db.patient.count(), count + 2)
    assert.equal(await db.activation.count({ where: { patientId: p.id } }), 1)
  })
  await call('auth/code', { email: 'bad@address' }, 400)
  await call('auth/code', { email, phone: '13900002001' }, 400)
  const code = await issue(email, 'register')
  const form = { number, activation, email: email.toLowerCase(), code, password, confirm: password }
  await call('auth/register', { ...form, code: 'incorrect' }, 400)
  await call('auth/reset', form, 400)
  await call('auth/register', form)
  const s = await call('state')
  assert.equal(s.patient.email, 'p***@example.com')
  assert.equal(s.patient.phone, '')
  assert.equal(s.patient.number, number)
  await call('identity', { name: '不能改写', sex: '男', birthDate: '1990-01-01' }, 409)
  const a = await db.portalAccount.findUniqueOrThrow({ where: { patientId: p.id } })
  assert.equal(a.phoneHash, null)
  assert.ok(!JSON.stringify(a).includes(email.toLowerCase()))
  await call('auth/register', form, 400)
  await call('logout', {})
  await call('auth/login', { email, password })
  const prior = cookie
  const reset = await issue(email, 'reset')
  await call('auth/reset', { email, code: reset, password: 'new123', confirm: 'new123' })
  cookie = prior
  await call('state', undefined, 401)
  await call('auth/login', { email, password: 'new123' })
  await call('state')
  // 重置验证码不可用于换绑，第三次发码还会触发限流。
  const next = 'patient.two@example.com'
  await call(
    'email',
    { previous: email, email: next, old: 'new123', oldCode: reset, code: '000000' },
    400,
  )
  await call('auth/code', { email, purpose: 'email' }, 429)
  // 过一分钟后验证换绑成功，原邮箱不可再登录。
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 61000)
  try {
    const oldCode = await issue(email, 'email')
    const freshCode = await issue(next, 'email')
    await call('email', { old: 'new123', previous: email, email: next, oldCode, code: freshCode })
    await call('auth/login', { email, password: 'new123' }, 401)
    await call('auth/login', { email: next, password: 'new123' })
    const updated = await call('state')
    assert.equal(updated.patient.number, number)
    assert.equal(
      (await db.portalAccount.findUniqueOrThrow({ where: { patientId: p.id } })).emailHash,
      emailIdentity(next).hash,
    )
    await call('logout', {})
    await call('auth/code', { phone: '13900004567', purpose: 'login' }, 400)
    const loginCode = await issue(next, 'login')
    await call('auth/reset', { email: next, code: loginCode, password, confirm: password }, 400)
    await call('auth/login', { email: next, code: '000000' }, 400)
    await call('auth/login', { email: next, password, code: loginCode }, 400)
    await call('auth/login', { email: next.toUpperCase(), code: loginCode })
    assert.equal((await call('state')).patient.number, number)
    await call('logout', {})
    await call('auth/login', { email: next, code: loginCode }, 400)
    await call('state', undefined, 401)
  } finally {
    clock.mock.restore()
  }
  // 邮件网关成功与拒绝均用本地替身，未将患者身份或凭证纳入邮件。
  process.env.HOS_RESEND_API_KEY = 'mock'
  process.env.HOS_EMAIL_FROM = 'test@example.org'
  const post = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    assert.deepEqual(body.to, [email.toLowerCase()])
    assert.ok(!body.text.includes(activation) && !body.text.includes(number))
    return new Response('{"id":"mock"}')
  })
  await sendEmailCode(emailIdentity(email), 'register', '123456')
  post.mock.mockImplementation(async () => new Response('', { status: 403 }))
  await assert.rejects(sendEmailCode(emailIdentity(email), 'register', '123456'), /邮件发送失败/)
})

test('AC-41 日结差异、过期预览、重复确认和跨日退费按分核对', async (t) => {
  const { session, db, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const cashier = await session('20001')
  const w = (await cashier('/cashier/windows'))[0]
  const desk = { actor: '20001', windowId: w.id, windowName: w.name }
  const post = (action: string, body: object = {}, status = 201) =>
    cashier('/cashier/' + action, 'POST', { windowId: w.id, ...body }, status)
  const day = localDay(new Date(Date.now() - 86400000))
  const { patientId, departmentId } = await db.bill.findFirstOrThrow()
  const totals: Record<string, number> = {
    微信: 520000,
    支付宝: 310000,
    银行卡: 206000,
    现金: 200000,
  }
  let first = ''
  for (const [channel, net] of Object.entries(totals)) {
    const amount = net + (channel === '微信' ? 32000 : 0)
    const bill = await db.bill.create({
      data: {
        patientId,
        departmentId,
        number: 'SF' + randomUUID(),
        amount,
        lines: [{ name: '模拟收费', quantity: 1, price: amount, unit: '次' }],
        status: '已缴费',
        payments: {
          create: { ...desk, day, amount, channel, kind: '收费', ticket: 'PJ' + randomUUID() },
        },
      },
    })
    if (channel === '微信') first = bill.id
  }
  const preview = await post('closing')
  const refund = (day: string, amount: number) =>
    db.payment.create({
      data: {
        ...desk,
        day,
        amount,
        channel: '微信',
        kind: '退款',
        ticket: 'TK' + randomUUID(),
        billId: first,
      },
    })
  await refund(day, 32000)
  await post('close', { day, stamp: preview.stamps[day], cash: 200000 }, 409)
  const confirm = { day, stamp: (await post('closing')).stamps[day], cash: 200000 }
  await post('close', { ...confirm, cash: 199999 }, 409)
  await post('close', confirm)
  await post('close', confirm, 409)
  const closing = await post('closing')
  assert.equal(closing.closings.length, 1)
  const result = closing.closings[0]
  assert.equal(result.net, 1236000)
  const net: Record<string, number> = {}
  for (const e of result.snapshot.events)
    net[e.channel] = (net[e.channel] ?? 0) + (e.kind === '收费' ? e.amount : -e.amount)
  assert.deepEqual(net, totals)
  await refund(localDay(), 100)
  const later = await post('closing')
  assert.deepEqual(later.closings, closing.closings)
  assert.ok(
    later.payments.some(
      (p: { day: string; amount: number }) => p.day === localDay() && p.amount === 100,
    ),
  )
})

test('QQ 邮箱使用加密 SMTP，按用途发送，拒绝时不泄露服务器应答', async (t) => {
  const { sendEmailCode, emailIdentity } =
    await import('../apps/api/src/modules/operations/patient-email')
  const key = 'abcdefghijklmnop'
  const sender = 'test@qq.com'
  const to = emailIdentity('recipient@example.org')
  const config = { HOS_EMAIL_FROM: sender, HOS_RESEND_API_KEY: '', HOS_QQ_SMTP_CODE: key }
  for (const [name, value] of Object.entries(config)) {
    const original = process.env[name]
    process.env[name] = value
    t.after(() => {
      if (original === undefined) delete process.env[name]
      else process.env[name] = original
    })
  }
  let reject = false
  let commands: string[] = []
  let connections = 0
  t.mock.method(tls, 'connect', (opts: tls.ConnectionOptions) => {
    connections++
    assert.equal(opts.host, 'smtp.qq.com')
    assert.equal(opts.port, 465)
    assert.equal(opts.servername, opts.host)
    assert.equal(opts.rejectUnauthorized, true)
    commands = []
    const replies = [
      '250-host\r\n250 AUTH LOGIN',
      '334 user',
      '334 password',
      reject ? '535 ' + key : '235 ok',
      '250 ok',
      '250 ok',
      '354 start',
      '250 queued',
      '221 bye',
    ]
    const socket = new Duplex({
      read() {},
      write(data, _encoding, done) {
        commands.push(data.toString().replace(/\r\n$/, ''))
        const reply = replies.shift()
        this.push(reply + '\r\n')
        done()
      },
    })
    socket.push('220 welcome\r')
    setImmediate(() => socket.push('\n'))
    return socket
  })
  for (const purpose of ['login', 'register', 'reset', 'email'] as const) {
    const result = await sendEmailCode(to, purpose, '123456')
    assert.ok(!result.includes('123456') && !result.includes(to.email))
    assert.deepEqual(commands.slice(0, 7), [
      'EHLO localhost',
      'AUTH LOGIN',
      Buffer.from(sender).toString('base64'),
      Buffer.from(key).toString('base64'),
      'MAIL FROM:<' + sender + '>',
      'RCPT TO:<' + to.email + '>',
      'DATA',
    ])
    const body = Buffer.from(
      commands[7]!.split('\r\n\r\n')[1]!.split('\r\n.')[0]!,
      'base64',
    ).toString()
    assert.ok(body.includes('123456') && body.includes('5 分钟'))
    assert.equal(commands[8], 'QUIT')
  }
  reject = true
  await assert.rejects(
    sendEmailCode(to, 'login', '123456'),
    (err: Error) => err.message.includes('邮件发送失败') && !err.message.includes(key),
  )
  assert.equal(commands.length, 4)
  process.env.HOS_RESEND_API_KEY = 'mock'
  await assert.rejects(sendEmailCode(to, 'login', '123456'), /尚未正确配置/)
  assert.equal(connections, 5)
})
