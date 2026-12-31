import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('8.2 · 科室建库、并发版本、分类树、标签、角色隔离与停库', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  const { db, session } = await testHospital(t)
  const head = await session('10023'),
    other = await session('10032'),
    doctor = await session('10021'),
    nurse = await session('10022')
  const { id: departmentId } = await db.department.findUniqueOrThrow({ where: { code: 'heart' } })
  const list = '/knowledge/bases'
  const body = { name: '  导诊培训  ', type: 'DEPARTMENT', tags: ['入职'] }
  const key = randomUUID()
  const base = await head(list, 'POST', body, 201, key)
  const route = list + '/' + base.id
  assert.equal(base.active, false)
  assert.equal((await head(list, 'POST', body, 201, key)).id, base.id)
  await head(list, 'POST', { ...body, name: '重放' }, 409, key)
  await head(list, 'POST', body, 409)
  await other(list, 'POST', { ...body, departmentId }, 403)
  await doctor(list, 'POST', body, 403)
  await head(list, 'POST', { name: '越权', type: 'PATIENT_SERVICE' }, 403)
  await head(route + '/status', 'POST', { expectedVersion: 1, active: true }, 409)
  assert.equal((await head(list + '?manage=1')).total, 1)
  assert.equal((await doctor(list)).total, 0)
  await other(route, 'GET', undefined, 404)
  await other(route, 'PATCH', { name: '越权', expectedVersion: 1 }, 404)
  await head(route, 'PATCH', { name: '重命名', type: 'PATIENT_SERVICE', expectedVersion: 1 }, 400)
  const parent = await head(route + '/categories', 'POST', { name: '新职工', expectedVersion: 1 })
  await head(route + '/categories', 'POST', { name: '新职工', expectedVersion: 2 }, 409)
  const child = await head(route + '/categories', 'POST', {
    parentId: parent.itemId,
    name: '岗前须知',
    expectedVersion: 2,
  })
  const parentPath = '/knowledge/categories/' + parent.itemId
  await head(parentPath, 'DELETE', { expectedVersion: 3 }, 409)
  await head(parentPath, 'PATCH', { parentId: child.itemId, expectedVersion: 3 }, 409)
  await head(route + '/tags', 'POST', { name: '入职', expectedVersion: 3 }, 409)
  await head(route + '/tags', 'POST', { name: '新标签', expectedVersion: 2 }, 409)
  const tag = await head(route + '/tags', 'POST', { name: '新标签', expectedVersion: 3 })
  await head('/knowledge/tags/' + tag.itemId, 'PATCH', { name: '入门', expectedVersion: 4 })
  const grant = {
    subjectType: 'STAFF',
    roleCode: 'DOCTOR',
    departmentId,
    action: 'READ',
    effect: 'ALLOW',
  }
  await head(
    route + '/permissions',
    'PUT',
    { rules: [{ ...grant, action: 'GRANT' }], expectedVersion: 5 },
    403,
  )
  await head(
    route + '/permissions',
    'PUT',
    { rules: [{ ...grant, departmentId: null }], expectedVersion: 5 },
    403,
  )
  await head(route + '/permissions', 'PUT', { rules: [grant], expectedVersion: 5 })
  await head(route + '/status', 'POST', { active: true, expectedVersion: 6 })
  await doctor(route + '/permissions', 'GET', undefined, 403)
  assert.equal((await doctor(list + '?facets=1')).facets.categories.length, 2)
  assert.equal((await nurse(list + '?facets=1')).facets.tags.length, 0)
  assert.equal((await doctor(list + '?facets=1&categoryId=' + child.itemId + '&tagId=' + tag.itemId)).total, 1)
  await doctor(list + '?manage=1', 'GET', undefined, 403)
  for (const query of [
    'q=入门',
    'q=岗前',
    'q=导诊',
    'categoryId=' + parent.itemId,
    'tagId=' + tag.itemId,
  ]) {
    assert.equal((await doctor(list + '?' + query)).total, 1)
    assert.equal((await nurse(list + '?' + query)).total, 0)
  }
  const second = await head(list, 'POST', { name: '第二库', type: 'MEDICAL' })
  const route2 = list + '/' + second.id
  await head(
    route2 + '/categories',
    'POST',
    { name: '新分类', parentId: parent.itemId, expectedVersion: 1 },
    400,
  )
  await head(route2 + '/permissions', 'PUT', { rules: [grant], expectedVersion: 1 })
  await head(route2 + '/status', 'POST', { active: true, expectedVersion: 2 })
  const paged = await doctor(list + '?page=2&pageSize=1')
  assert.equal(paged.total, 2)
  assert.equal(paged.items.length, 1)
  assert.equal((await doctor(route + '/taxonomy')).categories.length, 2)
  await head(route + '/status', 'POST', { active: false, expectedVersion: 7 })
  await doctor(route, 'GET', undefined, 404)
  await doctor(route + '/taxonomy', 'GET', undefined, 404)
  assert.equal((await doctor(list + '?q=入门')).total, 0)
  assert.equal((await doctor(list + '?facets=1')).facets.categories.length, 0)
  assert.equal((await head(list + '?manage=1&active=0')).total, 1)
  await head('/knowledge/tags/' + tag.itemId, 'DELETE', { expectedVersion: 8 })
  await head('/knowledge/categories/' + child.itemId, 'PATCH', {
    parentId: null,
    expectedVersion: 9,
  })
  await head(parentPath, 'DELETE', { expectedVersion: 10 })
  const edited = await head(route, 'PATCH', { name: '新版', cover: 'NURSING', expectedVersion: 11 })
  assert.equal(edited.version, 12)
  const me = await doctor('/me')
  await doctor('/me/department', 'PUT', { department: 'lung', expectedVersion: me.version })
  await doctor(list, 'GET', undefined, 409)
  await doctor('/me')
  assert.equal((await doctor(list)).total, 0)
  await doctor(route2, 'GET', undefined, 404)
})

test('8.2 · 院级授权、撤权和患者服务目录', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  const { db, session, url } = await testHospital(t)
  const admin = await session('10001')
  const list = '/knowledge/bases'
  const base = await admin(list, 'POST', { name: '就医指南', type: 'PATIENT_SERVICE' })
  const route = list + '/' + base.id
  const patient = await db.patient.findFirstOrThrow()
  const account = await db.portalAccount.create({ data: { patientId: patient.id } })
  const { digest } = await import('../apps/api/src/modules/operations/access')
  const token = randomUUID()
  await db.portalSession.create({
    data: {
      digest: digest(token),
      patientId: patient.id,
      version: account.version,
      expiresAt: new Date(Date.now() + 60000),
    },
  })
  const get = (path: string) =>
    fetch(url + '/patient' + path, { headers: { cookie: 'hos_patient=' + token } })
  assert.equal((await get(route)).status, 404)
  const rule = { subjectType: 'PATIENT', action: 'READ', effect: 'ALLOW' }
  await admin(
    route + '/permissions',
    'PUT',
    { expectedVersion: 1, rules: [{ ...rule, action: 'REVIEW' }] },
    403,
  )
  await admin(route + '/permissions', 'PUT', { expectedVersion: 1, rules: [rule] })
  await admin(route + '/status', 'POST', { expectedVersion: 2, active: true })
  assert.equal((await (await get(list)).json()).data.total, 1)
  assert.equal((await get(route)).status, 200)
  assert.equal((await get(list + '?manage=1')).status, 403)
  assert.equal((await get(route + '/permissions')).status, 404)
  await admin(route + '/permissions', 'PUT', { expectedVersion: 3, rules: [] })
  assert.equal((await get(route)).status, 404)
  assert.equal((await (await get(list)).json()).data.total, 0)
  process.env.KNOWLEDGE_ENABLED = '0'
  await admin(list, 'GET', undefined, 404)
  assert.equal((await get(list)).status, 404)
})
