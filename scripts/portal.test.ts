import { randomUUID } from 'node:crypto'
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
  const refund = await post('refund', { query, id: bill.id, quantities: [1], reason: '退号' })
  await post('review', { id: refund.id, approve: true }, 403, other)
  await db.policy.update({ where: { role: 'CASHIER' }, data: { denied: [] } })
  await post('review', { id: refund.id, approve: true }, 403)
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
