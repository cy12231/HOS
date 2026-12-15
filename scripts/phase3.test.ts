import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { unlinkSync } from 'node:fs'
import { resolve } from 'node:path'

test('第三阶段 · 双科室接口验收', async (t) => {
  process.env.NODE_ENV = 'test'
  process.env.HOS_LOCAL_DEMO = '1'
  process.env.HOS_WEB_ORIGIN = 'http://localhost:3000'
  const name = 'test-' + process.pid + '.db'
  execFileSync(
    process.execPath,
    [
      'packages/database/prisma-cli.mjs',
      'db',
      'push',
      '--skip-generate',
      '--schema',
      'node_modules/.hos-demo/schema.prisma',
    ],
    { env: { ...process.env, DATABASE_URL: 'file:./' + name } },
  )
  const { createApp } = await import('../apps/api/src/main')
  const { Database, localDay, hashPassword } =
    await import('../apps/api/src/modules/operations/database')
  const { seed } = await import('../apps/api/src/modules/operations/fixtures')
  const app = await createApp()
  const db = app.get(Database).client
  t.after(async () => {
    await app.close()
    unlinkSync(resolve('node_modules/.hos-demo', name))
  })
  await seed(db, '123456', true)
  await app.listen(0, '127.0.0.1')
  const url = (await app.getUrl()) + '/api/v1'
  async function session(login: string, password = '123456') {
    let cookie = '',
      csrf = '',
      version = 1
    async function call(
      path: string,
      method = 'GET',
      body?: unknown,
      status = method === 'POST' ? 201 : 200,
    ) {
      const res = await fetch(url + path, {
        method,
        headers: {
          cookie,
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          'x-context-version': String(version),
          'x-csrf-token': csrf,
        },
        body: JSON.stringify(body),
      })
      const payload = await res.json()
      assert.equal(
        res.status,
        status,
        method + ' ' + path + ' ' + JSON.stringify(payload).slice(0, 200),
      )
      if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0]!
      if (path === '/me' && payload.data) {
        csrf = payload.data.csrf
        version = payload.data.version
      }
      return payload.data
    }
    await call('/auth/login', 'POST', { login, password })
    await call('/me')
    return call
  }
  const a = await session('10023'),
    b = await session('10032'),
    doctor = await session('10021'),
    nurse = await session('10022'),
    admin = await session('10001')
  const day = localDay()
  const tomorrow = localDay(new Date(Date.now() + 86400000))
  await t.test('AC-03 任职范围、角色上限及版本控制', async () => {
    const body = { active: false, validFrom: day, validUntil: '', expectedVersion: 1 }
    await a('/departments/lung/staff/10024', 'PUT', body, 403)
    await a('/departments/heart/staff/10023', 'PUT', body, 404)
    await a('/departments/heart/staff/10028', 'PUT', { ...body, role: '医生' }, 400)
    await a('/departments/heart/staff/10028', 'PUT', body)
    await a('/departments/heart/staff/10028', 'PUT', body, 409)
    assert.equal((await b('/departments/lung/staff?keyword=10024')).items[0].active, true)
    assert.equal((await a('/departments/heart/staff?keyword=10028')).items[0].active, false)
  })
  await t.test('排班跨科冲突、无效任职、日期校验、调整与删除', async () => {
    const body = { day: tomorrow, period: '早班', staff: '10021' }
    await a('/schedules', 'POST', { ...body, staff: '10028' }, 404)
    await a('/schedules', 'POST', { ...body, day: '2026-02-30' }, 400)
    await a('/schedules', 'POST', { ...body, staff: '10024' }, 404)
    const { id } = await a('/schedules', 'POST', body)
    await b('/schedules', 'POST', body, 409)
    const patch = { ...body, period: '晚班', expectedVersion: 1 }
    await b('/schedules/' + id, 'PATCH', patch, 404)
    await a('/schedules/' + id, 'PATCH', patch)
    await a('/schedules/' + id, 'DELETE', { expectedVersion: 1 }, 409)
    assert.equal((await a('/schedules?day=' + tomorrow)).items[0].period, '晚班')
    await a('/schedules/' + id, 'DELETE', { expectedVersion: 2 })
  })
  await t.test('AC-04 统计与分页口径、患者去重和跨科搜索', async () => {
    const list = await a('/patients?from=' + day + '&to=' + day + '&pageSize=2')
    const report = await a('/reports/department?from=' + day + '&to=' + day)
    assert.equal(list.total, 12)
    assert.equal(list.items.length, 2)
    assert.equal(list.total, report.total)
    assert.equal(report.patients, 11)
    assert.equal(report.seen + report.waiting, report.total)
    assert.equal((await b('/reports/department')).total, 2)
    assert.equal((await a('/patients?keyword=260013')).total, 0)
    await a('/patients?departmentId=lung', 'GET', undefined, 400)
    await admin('/patients', 'GET', undefined, 403)
    await nurse('/reports/department', 'GET', undefined, 403)
  })
  await t.test('AC-05、06 逐次就诊和护理授权、切换后旧请求失效', async () => {
    assert.equal((await doctor('/patients?view=queue&from=' + day + '&to=' + day)).total, 8)
    await doctor('/encounters/260001?view=queue', 'GET', undefined, 403)
    await doctor('/encounters/260014', 'GET', undefined, 404)
    await doctor('/encounters/260013', 'GET', undefined, 404)
    await nurse('/encounters/260014', 'GET', undefined, 404)
    assert.equal((await doctor('/patients/P1001/encounters?from=' + day + '&to=' + day)).total, 1)
    await doctor('/me/department', 'PUT', { department: 'lung', expectedVersion: 1 })
    await doctor('/patients', 'GET', undefined, 409)
    await doctor('/me')
    await doctor('/encounters/260001', 'GET', undefined, 404)
    assert.equal((await doctor('/patients')).total, 1)
  })
  const lungDirector = {
    role: '科室主任',
    active: true,
    phone: '',
    departments: ['lung'],
    expectedVersion: 1,
  }
  await t.test('只有历史就诊可直接换岗，原责任人保留，原会话失效', async () => {
    const original = await session('10024')
    const path = '/users/10024'
    const work = await admin(path + '/assignments')
    assert.equal(work.groups[0].seen, 1)
    assert.equal(work.groups[0].tasks.length, 0)
    await admin(path, 'PATCH', { ...lungDirector, name: '王晨' })
    await original('/me', 'GET', undefined, 401)
    assert.equal((await a('/me')).user.role, '科室主任')
    assert.equal((await b('/patients?keyword=260013')).items[0].doctor, '10024')
    await admin(path, 'PATCH', { ...lungDirector, name: '王晨', role: '医生', expectedVersion: 2 })
  })
  await t.test('管理分工只展示必要信息，候诊仅可转给同科有效医生，阻止重复转交和越权', async () => {
    const path = '/users/10021/assignments'
    await a(path, 'GET', undefined, 403)
    await doctor(path, 'GET', undefined, 403)
    await nurse(path, 'GET', undefined, 403)
    const work = await admin(path)
    assert.doesNotMatch(JSON.stringify(work), /patient|260012|姚立|P1012|doctorId|encounterId/i)
    const group = work.groups.find((d: { dept: string }) => d.dept === 'lung')
    const task = group.tasks[0]
    assert.equal(task.items.length, 1)
    assert.deepEqual(
      task.candidates.map((u: { login: string }) => u.login),
      ['10024'],
    )
    const body = {
      kind: 'visit',
      keys: [task.items[0].key],
      expectedVersion: work.version,
      recipient: '10024',
    }
    const url = path + '/lung/transfer'
    await admin(
      '/users/10021',
      'PATCH',
      { ...lungDirector, name: '林晓雨', role: '医生', departments: ['heart'] },
      409,
    )
    await b(url, 'POST', body, 403)
    await admin(url, 'POST', { ...body, recipient: '10021' }, 400)
    for (const recipient of ['10027', '10033', '10032'])
      await admin(url, 'POST', { ...body, recipient }, 409)
    await admin(url, 'POST', { ...body, expectedVersion: 2 }, 409)
    await admin(url, 'POST', { ...body, keys: [...body.keys, '0'.repeat(64)] }, 409)
    assert.equal((await doctor('/patients')).total, 1)
    await admin(url, 'POST', body)
    await admin(url, 'POST', body, 409)
    assert.equal((await doctor('/patients')).total, 0)
    const receiver = await session('10024')
    assert.equal((await receiver('/encounters/260012')).doctor, '10024')
    assert.equal((await a('/patients?keyword=260001')).items[0].doctor, '10021')
    assert.ok(
      await db.audit.findFirst({
        where: { actor: '10001', dept: 'lung', action: '转交用户分工', result: '成功' },
      }),
    )
  })
  await t.test('护理只转交未完成项，保留已完成记录，接收人获授权后允许原护士调岗', async () => {
    const path = '/users/10033'
    const body = { ...lungDirector, name: '许清' }
    await admin(path, 'PATCH', body, 409)
    const work = await admin(path + '/assignments')
    const group = work.groups[0]
    assert.equal(group.completed, 1)
    assert.equal(group.tasks[0].items.length, 1)
    assert.equal(group.tasks[0].candidates.length, 0)
    const source = await session('10033')
    await admin('/users', 'POST', {
      name: '测试护士',
      role: '护士',
      active: true,
      phone: '',
      departments: ['lung'],
      login: '10095',
      password: 'test-password-95',
    })
    const url = path + '/assignments/lung/transfer'
    const transfer = {
      kind: 'care',
      keys: [group.tasks[0].items[0].key],
      recipient: '10095',
      expectedVersion: work.version,
    }
    await admin(url, 'POST', { ...transfer, recipient: '10024' }, 409)
    await admin(url, 'POST', { ...transfer, recipient: '10022' }, 409)
    await admin(url, 'POST', transfer)
    await source('/encounters/260012', 'GET', undefined, 404)
    assert.equal((await source('/encounters/260013')).care, '已完成')
    const next = await session('10095', 'test-password-95')
    assert.equal((await next('/encounters/260012')).care, '护理中')
    await next('/encounters/260013', 'GET', undefined, 404)
    await admin(path, 'PATCH', body)
    await source('/me', 'GET', undefined, 401)
    assert.equal((await admin(path + '/assignments')).groups[0].completed, 1)
    assert.equal((await (await session('10033'))('/me')).user.role, '科室主任')
  })
  await t.test('分批转交、排班拦截和任职限制', async () => {
    const base = '/users/10022/assignments'
    const work = await admin(base)
    const group = work.groups[0]
    assert.equal(group.shifts, 1)
    const task = group.tasks[0]
    assert.ok(task.items.length > 1)
    const transfer = {
      kind: 'care',
      recipient: '10029',
      keys: [task.items[0].key],
      expectedVersion: work.version,
    }
    await admin(base + '/heart/transfer', 'POST', transfer)
    assert.equal((await admin(base)).groups[0].tasks[0].items.length, task.items.length - 1)
    await admin('/users/10029/assignments/heart/transfer', 'POST', {
      ...transfer,
      recipient: '10022',
    })
    assert.equal((await admin(base)).groups[0].tasks[0].items.length, task.items.length)
    await admin('/users/10029', 'PATCH', { ...lungDirector, name: '许曼' }, 409)
    await b(
      '/departments/lung/staff/10024',
      'PUT',
      { active: false, validFrom: day, validUntil: '', expectedVersion: 1 },
      409,
    )
  })
  await t.test('组织维护、撤销全局任职与会话失效', async () => {
    const { id } = await admin('/departments', 'POST', {
      name: '综合门诊',
      location: '一楼',
      active: true,
    })
    await admin('/departments/' + id, 'PATCH', {
      name: '综合门诊',
      location: '二楼',
      active: true,
      expectedVersion: 1,
    })
    const user = {
      name: '测试人员',
      phone: '',
      role: '医生',
      active: true,
      departments: ['heart', id],
    }
    await admin('/users', 'POST', { ...user, login: '10088', password: 'test-password-88' })
    await admin('/users/10088', 'PATCH', { ...user, departments: [id], expectedVersion: 1 })
    await a(
      '/departments/heart/staff/10088',
      'PUT',
      { active: true, validFrom: day, validUntil: '', expectedVersion: 2 },
      404,
    )
    assert.equal((await a('/departments/heart/staff?keyword=10088')).total, 0)
    await admin('/users/10021', 'PATCH', {
      name: '林晓雨',
      role: '医生',
      active: true,
      phone: '',
      departments: ['heart'],
      expectedVersion: 1,
    })
    await doctor('/patients', 'GET', undefined, 401)
    await admin(
      '/users',
      'POST',
      { ...user, role: '其他', login: '10089', password: 'test-password-89' },
      404,
    )
  })
  await t.test('管理员独立设置密码、撤销多端会话，保留用户资料、排班与分工', async () => {
    const login = '10021'
    const path = '/users/' + login + '/password'
    const first = await session(login)
    const second = await session(login)
    const before = (await first('/me')).user
    const work = await admin('/users/' + login + '/assignments')
    const password = '  new-pass-21  '
    const body = { password, expectedVersion: before.version }
    await a(path, 'PUT', body, 403)
    await first(path, 'PUT', body, 403)
    await nurse(path, 'PUT', body, 403)
    for (const invalid of [null, 42, '', ' '.repeat(6), 'x'.repeat(5), 'x'.repeat(19)])
      await admin(path, 'PUT', { ...body, password: invalid }, 400)
    await admin(path, 'PUT', { ...body, role: '超级管理员' }, 400)
    await admin('/users/99999/password', 'PUT', body, 404)
    assert.equal((await first('/me')).user.version, before.version)
    const result = await admin(path, 'PUT', body)
    assert.deepEqual(result, { id: login, version: before.version + 1, signedOut: false })
    await first('/me', 'GET', undefined, 401)
    await second('/me', 'GET', undefined, 401)
    await first('/auth/login', 'POST', { login, password: '123456' }, 401)
    await first('/auth/login', 'POST', { login, password: password.trim() }, 401)
    const fresh = await session(login, password)
    await admin(path, 'PUT', { ...body, password: 'stale-password-21' }, 409)
    assert.deepEqual((await fresh('/me')).user, { ...before, version: before.version + 1 })
    assert.deepEqual((await admin('/users/' + login + '/assignments')).groups, work.groups)
    const record = await db.user.findUniqueOrThrow({ where: { login } })
    assert.notEqual(record.passwordHash, password)
    const logs = await db.audit.findMany({ where: { action: '设置用户密码', target: login } })
    assert.ok(logs.some((l) => l.actor === '10001' && l.result === '成功'))
    const visible = JSON.stringify([logs, await admin('/me'), result])
    assert.ok(!visible.includes(password.trim()) && !visible.includes(record.passwordHash))
  })
  await t.test('管理员为本人设置密码时也必须重新登录', async () => {
    const login = '10092'
    await admin('/users', 'POST', {
      login,
      name: '测试管理员',
      role: '超级管理员',
      departments: [],
      phone: '',
      active: true,
      password: 'secret',
    })
    const self = await session(login, 'secret')
    const password = 'x'.repeat(18)
    const result = await self('/users/' + login + '/password', 'PUT', {
      password,
      expectedVersion: 1,
    })
    assert.equal(result.signedOut, true)
    await self('/me', 'GET', undefined, 401)
    const renewed = await session(login, password)
    assert.equal((await renewed('/me')).user.role, '超级管理员')
  })
  await t.test('新增、登录、设置密码统一限制为 6 至 18 位', async () => {
    const login = '10093'
    const profile = {
      login,
      name: '密码测试',
      role: '医生',
      departments: ['heart'],
      active: true,
      phone: '',
    }
    for (const password of ['12345', 'x'.repeat(19), ' '.repeat(6)]) {
      await admin('/users', 'POST', { ...profile, password }, 400)
      await admin('/auth/login', 'POST', { login, password }, 400)
    }
    const password = 'y'.repeat(18)
    await admin('/users', 'POST', { ...profile, password })
    const original = await session(login, password)
    await admin('/users/' + login + '/password', 'PUT', { password: '123456', expectedVersion: 1 })
    await original('/me', 'GET', undefined, 401)
    const renewed = await session(login)
    assert.equal((await renewed('/me')).user.id, login)
  })
  await t.test('旧版长密码只能在验证成功后换新，撤销旧会话且不能重复使用', async () => {
    const login = '10094'
    await admin('/users', 'POST', {
      login,
      name: '旧版用户',
      role: '医生',
      departments: ['heart'],
      active: true,
      phone: '',
      password: '123456',
    })
    const old = await session(login)
    const password = 'a'.repeat(48)
    await db.user.update({ where: { login }, data: { passwordHash: await hashPassword(password) } })
    const newPassword = '123abc'
    await old('/auth/login', 'POST', { login, password }, 400)
    await old('/auth/login', 'POST', { login, password, newPassword: 'abcde' }, 400)
    await old('/auth/login', 'POST', { login, password, newPassword: 'b'.repeat(19) }, 400)
    await old('/auth/login', 'POST', { login, password: 'z'.repeat(48), newPassword }, 401)
    assert.equal((await old('/me')).user.version, 1)
    const other = await session('10031')
    await other('/auth/login', 'POST', { login, password, newPassword })
    const me = await other('/me')
    assert.equal(me.user.id, login)
    assert.equal(me.user.version, 2)
    await old('/me', 'GET', undefined, 401)
    await old('/auth/login', 'POST', { login, password, newPassword }, 401)
    const renewed = await session(login, newPassword)
    assert.equal((await renewed('/me')).user.id, login)
  })
  await t.test('超级管理员按科室排班、解除停用冲突和撤权', async () => {
    const me = await admin('/me')
    assert.ok(me.permissions.includes('科室排班'))
    const dept = { name: '排班测试科', location: '三楼', active: true }
    const { id: code } = await admin('/departments', 'POST', dept)
    const base = '/departments/' + code
    const path = base + '/schedules'
    await admin('/users', 'POST', {
      name: '排班测试员',
      phone: '',
      role: '医生',
      active: true,
      departments: [code],
      login: '10090',
      password: 'test-password-90',
    })
    await admin('/schedules', 'GET', undefined, 400)
    await a(path, 'GET', undefined, 403)
    await nurse(path, 'GET', undefined, 403)
    await admin(path + '?range=upcoming&day=' + day, 'GET', undefined, 400)
    const shift = { day: tomorrow, period: '早班', staff: '10090' }
    await admin(path, 'POST', { ...shift, staff: '10024' }, 404)
    const { id } = await admin(path, 'POST', shift)
    const disable = { ...dept, active: false, expectedVersion: 1 }
    await admin(base, 'PATCH', disable, 409)
    assert.equal((await admin(path + '?day=' + day)).total, 0)
    const list = await admin(path + '?range=upcoming')
    assert.equal(list.total, 1)
    assert.equal(list.items[0].day, tomorrow)
    assert.equal(list.items[0].dept, code)
    const item = path + '/' + id
    const change = { ...shift, period: '晚班', expectedVersion: 1 }
    await admin('/departments/heart/schedules/' + id, 'PATCH', change, 404)
    await admin('/departments/heart/schedules/' + id, 'DELETE', { expectedVersion: 1 }, 404)
    await admin(item, 'PATCH', change)
    await admin(item, 'DELETE', { expectedVersion: 1 }, 409)
    await admin(item, 'DELETE', { expectedVersion: 2 })
    assert.ok(
      await db.audit.findFirst({
        where: { actor: '10001', dept: code, action: '移除排班', target: id, result: '成功' },
      }),
    )
    assert.equal((await admin(path + '?range=upcoming')).total, 0)
    await admin(base, 'PATCH', disable)
    await admin(path)
    await admin(path, 'POST', shift, 409)
    assert.equal((await admin('/me')).user.dept, me.user.dept)
    await admin('/roles/超级管理员/permissions', 'PUT', {
      denied: ['科室排班'],
      expectedVersion: 1,
    })
    await admin(path, 'GET', undefined, 403)
    await admin('/departments/heart/schedules', 'POST', shift, 403)
  })
  await t.test('撤权与失败审计', async () => {
    await admin('/roles/超级管理员/permissions', 'PUT', {
      denied: ['科室排班', '用户管理'],
      expectedVersion: 2,
    })
    await admin('/users/10021/assignments', 'GET', undefined, 403)
    await admin(
      '/users/10021/password',
      'PUT',
      { password: 'not-allowed-21', expectedVersion: 3 },
      403,
    )
    await admin('/users/10021/assignments/heart/transfer', 'POST', {}, 403)
    await admin('/roles/科室主任/permissions', 'PUT', { denied: ['科室排班'], expectedVersion: 1 })
    await a('/schedules', 'GET', undefined, 403)
    await a('/schedules', 'POST', { staff: '10021', day: tomorrow, period: '中班' }, 403)
    await a('/auth/logout', 'POST', {})
    await a('/me', 'GET', undefined, 401)
    const log = await db.audit.findFirst({ where: { actor: '10023', target: 'lung/10024' } })
    assert.match(log!.result, /无权/)
  })
})
