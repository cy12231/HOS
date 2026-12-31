import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('8.1 六种身份、库授权、跨科隔离和停用保护', async (t) => {
  const { db, session, url } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const admin = await session('10001'),
    head = await session('10023'),
    doctor = await session('10021'),
    nurse = await session('10022'),
    cashier = await session('20001'),
    outside = await session('10024')
  const endpoint = '/knowledge/capabilities'
  const previous = process.env.KNOWLEDGE_ENABLED
  t.after(() => {
    if (previous === undefined) delete process.env.KNOWLEDGE_ENABLED
    else process.env.KNOWLEDGE_ENABLED = previous
  })
  process.env.KNOWLEDGE_ENABLED = '0'
  assert.deepEqual((await admin(endpoint)).actions, [])
  process.env.KNOWLEDGE_ENABLED = '1'
  assert.equal((await fetch(url + endpoint)).status, 401)
  assert.equal((await fetch(url + '/patient' + endpoint)).status, 401)
  assert.equal((await admin(endpoint)).searchMode, 'KEYWORD')
  assert.equal((await admin(endpoint)).externalAI, false)
  await doctor(endpoint + '?hospitalId=' + randomUUID(), 'GET', undefined, 400)
  for (const call of [admin, head]) assert.ok((await call(endpoint)).actions.includes('MANAGE'))
  for (const call of [doctor, nurse, cashier])
    assert.ok(!(await call(endpoint)).actions.includes('GRANT'))
  const { id: departmentId, hospitalId } = await db.department.findUniqueOrThrow({
    where: { code: 'heart' },
  })
  const { id: createdBy } = await db.user.findUniqueOrThrow({ where: { login: '10001' } })
  const base = await db.knowledgeBase.create({
    data: {
      hospitalId,
      departmentId,
      createdBy,
      name: '科内资料',
      normalizedName: '科内资料',
      type: 'DEPARTMENT',
    },
  })
  const route = endpoint + '?baseId=' + base.id
  await assert.rejects(
    db.knowledgePermission.create({
      data: { baseId: base.id, subjectType: 'PATIENT', action: 'READ', effect: 'ALLOW' },
    }),
  )
  await assert.rejects(
    db.knowledgePermission.create({
      data: {
        baseId: base.id,
        subjectType: 'STAFF',
        roleCode: 'DOCTOR',
        action: 'READ',
        effect: 'ALLOW',
      },
    }),
  )
  assert.deepEqual((await head(route)).actions, ['MANAGE', 'GRANT', 'STATS'])
  await doctor(route, 'GET', undefined, 404)
  await db.knowledgeBase.update({
    where: { id: base.id },
    data: {
      active: true,
      permissions: {
        create: [
          {
            subjectType: 'STAFF',
            roleCode: 'DOCTOR',
            departmentId,
            action: 'READ',
            effect: 'ALLOW',
          },
          {
            subjectType: 'STAFF',
            roleCode: 'DOCTOR',
            departmentId,
            action: 'ASK',
            effect: 'ALLOW',
          },
          {
            subjectType: 'STAFF',
            roleCode: 'NURSE',
            departmentId,
            action: 'DOWNLOAD',
            effect: 'ALLOW',
          },
        ],
      },
    },
  })
  assert.deepEqual((await doctor(route)).actions, ['READ', 'ASK'])
  const askList = '/knowledge/bases?ask=1'
  assert.equal((await doctor(askList)).items[0].id, base.id)
  await doctor(askList + '&manage=1', 'GET', undefined, 400)
  for (const call of [nurse, cashier, outside]) assert.equal((await call(askList)).total, 0)
  await db.knowledgePermission.updateMany({
    where: { baseId: base.id, action: 'ASK' },
    data: { effect: 'DENY' },
  })
  assert.equal((await doctor('/knowledge/bases')).total, 1)
  assert.equal((await doctor(askList)).total, 0)
  await db.knowledgePermission.updateMany({
    where: { baseId: base.id, action: 'ASK' },
    data: { effect: 'ALLOW' },
  })
  for (const call of [nurse, cashier, outside]) await call(route, 'GET', undefined, 404)
  const me = await admin('/me')
  assert.ok(me.knowledgePolicyOptions['医生'].includes('知识阅读'))
  await admin('/roles/医生/permissions', 'PUT', {
    denied: ['知识阅读'],
    expectedVersion: me.policyVersions['医生'],
  })
  await doctor(route, 'GET', undefined, 404)
  assert.equal((await doctor(askList)).total, 0)
  const patient = await db.patient.findFirstOrThrow({ where: { hospitalId } })
  const account = await db.portalAccount.upsert({
    where: { patientId: patient.id },
    update: {},
    create: { patientId: patient.id },
  })
  const token = randomUUID()
  const { digest } = await import('../apps/api/src/modules/operations/access')
  await db.portalSession.create({
    data: {
      digest: digest(token),
      patientId: patient.id,
      version: account.version,
      expiresAt: new Date(Date.now() + 60000),
    },
  })
  const asPatient = (path: string) =>
    fetch(url + path, { headers: { cookie: 'hos_patient=' + token } })
  assert.equal((await asPatient(endpoint)).status, 401)
  assert.equal((await asPatient('/patient' + route)).status, 404)
  const service = await db.knowledgeBase.create({
    data: {
      hospitalId,
      createdBy,
      type: 'PATIENT_SERVICE',
      name: '就医指南',
      normalizedName: '就医指南',
      active: true,
      permissions: { create: { subjectType: 'PATIENT', action: 'READ', effect: 'ALLOW' } },
    },
  })
  const patientRoute = '/patient' + endpoint + '?baseId=' + service.id
  await assert.rejects(
    db.knowledgeBase.create({
      data: {
        hospitalId,
        createdBy,
        type: 'HOSPITAL',
        name: '就医指南',
        normalizedName: '就医指南',
      },
    }),
  )
  await assert.rejects(
    db.knowledgePermission.create({
      data: { baseId: service.id, subjectType: 'PATIENT', action: 'READ', effect: 'ALLOW' },
    }),
  )
  await db.knowledgePermission.createMany({
    data: [
      {
        baseId: service.id,
        subjectType: 'STAFF',
        roleCode: 'NURSE',
        action: 'READ',
        effect: 'ALLOW',
      },
      {
        baseId: service.id,
        subjectType: 'STAFF',
        roleCode: 'NURSE',
        departmentId,
        action: 'READ',
        effect: 'DENY',
      },
    ],
  })
  await nurse(endpoint + '?baseId=' + service.id, 'GET', undefined, 404)
  assert.deepEqual((await (await asPatient(patientRoute)).json()).data.actions, ['READ'])
  assert.equal((await (await asPatient('/patient' + askList)).json()).data.total, 0)
  const grant = await db.knowledgePermission.create({
    data: { baseId: service.id, subjectType: 'PATIENT', action: 'ASK', effect: 'ALLOW' },
  })
  const list = (await (await asPatient('/patient' + askList)).json()).data
  assert.equal(list.total, 1)
  assert.equal(list.items[0].id, service.id)
  await db.knowledgePermission.update({ where: { id: grant.id }, data: { effect: 'DENY' } })
  assert.equal((await (await asPatient('/patient' + askList)).json()).data.total, 0)
  process.env.KNOWLEDGE_PATIENT_ENABLED = '0'
  assert.equal((await (await asPatient(patientRoute)).json()).data.enabled, false)
  assert.equal((await asPatient('/patient/knowledge/bases')).status, 404)
  delete process.env.KNOWLEDGE_PATIENT_ENABLED
  await db.knowledgeBase.update({ where: { id: service.id }, data: { active: false } })
  assert.equal((await asPatient(patientRoute)).status, 404)
})

test('8.1 任务重复领取、过期持有者和重试上限', async (t) => {
  const { db } = await testHospital(t)
  const { consume, scheduleProbe } = await import('../apps/api/src/modules/knowledge/tasks')
  const { id: hospital } = await db.hospital.findFirstOrThrow()
  const { id } = await scheduleProbe(db, hospital, randomUUID())
  const row = () => db.knowledgeTask.findUniqueOrThrow({ where: { id } })
  assert.equal(
    await consume(db, id, async () => {
      assert.equal(await consume(db, id, async () => assert.fail()), false)
      await db.knowledgeTask.update({ where: { id }, data: { leaseUntil: new Date(0) } })
      assert.equal(await consume(db, id, async () => {}), true)
    }),
    false,
  )
  assert.equal((await row()).status, 'SUCCEEDED')
  const bad = await scheduleProbe(db, hospital, randomUUID())
  for (let i = 0; i < 3; i++) {
    await db.knowledgeTask.update({ where: { id: bad.id }, data: { nextRunAt: new Date(0) } })
    await consume(db, bad.id, async () => {
      throw new Error('敏感错误')
    })
  }
  const failed = await db.knowledgeTask.findUniqueOrThrow({ where: { id: bad.id } })
  assert.equal(failed.status, 'FAILED')
  assert.equal(failed.errorCode, 'STORAGE_FAILED')
  assert.equal(failed.attempts, 3)
})
