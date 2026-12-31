import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, cpSync, rmSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { startHospital } from './test-hospital'

const appUrl = new URL(process.env.DATABASE_URL!)
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!)
assert.notEqual(process.env.NODE_ENV, 'production', '不能在生产模式运行联调')
for (const u of [appUrl, ownerUrl]) {
  assert.ok(
    ['postgresql:', 'postgres:'].includes(u.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname),
    '仅支持本机 PostgreSQL',
  )
  u.search = ''
  u.hash = ''
}
assert.equal(appUrl.host, ownerUrl.host)
assert.equal(appUrl.username, 'hos_app')
assert.notEqual(ownerUrl.username, appUrl.username)
const phase5 = process.env.HOS_PHASE5 === '1' || process.argv.includes('--phase5')
const stress = process.argv.includes('--stress') || process.env.HOS_BENCH === 'stress'
if (phase5)
  for (const endpoint of [process.env.REDIS_URL, process.env.MINIO_ENDPOINT])
    assert.ok(
      ['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint!).hostname),
      '第五阶段联调仅使用本地依赖',
    )
if (phase5) process.env.HOS_TEST_REDIS = '1'
process.env.NODE_ENV = 'test'
process.env.HOS_LOCAL_DEMO = '0'
process.env.HOS_WEB_ORIGIN = 'http://localhost:3000'
process.env.HOS_PORTAL_KEY = randomBytes(32).toString('hex')
process.env.HOS_RESEND_API_KEY = ''
process.env.HOS_QQ_SMTP_CODE = ''
process.env.HOS_EMAIL_FROM = ''
const root = resolve('packages/database/prisma')
function deploy(dir = root) {
  execFileSync(
    process.execPath,
    [
      'packages/database/prisma-cli.mjs',
      'migrate',
      'deploy',
      '--schema',
      join(dir, 'schema.prisma'),
    ],
    { stdio: 'inherit' },
  )
}
async function isolated(run: (owner: PrismaClient) => Promise<void>) {
  const name = 'hos_test_' + randomBytes(10).toString('hex')
  const control = new PrismaClient({ datasourceUrl: new URL('/postgres', ownerUrl).href })
  const owner = new PrismaClient({ datasourceUrl: new URL('/' + name, ownerUrl).href })
  let created = false
  try {
    await control.$executeRawUnsafe('CREATE DATABASE "' + name + '" TEMPLATE template0')
    created = true
    process.env.DATABASE_URL = new URL('/' + name, appUrl).href
    process.env.MIGRATION_DATABASE_URL = new URL('/' + name, ownerUrl).href
    const check = new PrismaClient()
    try {
      for (const db of [owner, check]) {
        const [row] = await db.$queryRaw<
          { db: string; actor: string }[]
        >`SELECT current_database() AS db,current_user AS actor`
        assert.equal(row?.db, name)
        assert.equal(row?.actor, db === check ? 'hos_app' : ownerUrl.username)
      }
    } finally {
      await check.$disconnect()
    }
    await run(owner)
  } finally {
    await owner.$disconnect()
    try {
      if (created && /^hos_test_[a-f0-9]{20}$/.test(name)) {
        await control.$executeRawUnsafe('DROP DATABASE "' + name + '"')
        console.log('已清理临时测试库', name)
      }
    } finally {
      await control.$disconnect()
    }
  }
}

test('PostgreSQL · 四角色历史库升级', async () => {
  await isolated(async (db) => {
    const tmp = mkdtempSync(resolve('node_modules/hos-upgrade-'))
    try {
      cpSync(join(root, 'schema.prisma'), join(tmp, 'schema.prisma'))
      for (const path of [
        'migration_lock.toml',
        '202612140001_fixed_roles',
        '202612150001_department_operations',
        '202612150002_clinical_core',
      ])
        cpSync(join(root, 'migrations', path), join(tmp, 'migrations', path), { recursive: true })
      deploy(tmp)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    assert.equal(await db.role.count(), 4)
    await db.$executeRaw`INSERT INTO hospitals(id,name,address,phone,notice) VALUES(gen_random_uuid(),'模拟医院','','','')`
    await db.$executeRaw`INSERT INTO departments(id,code,name,location,"hospitalId") SELECT gen_random_uuid(),'old','模拟科室','',id FROM hospitals`
    await db.$executeRaw`INSERT INTO patients(id,"hospitalId",number,name,sex,age) SELECT gen_random_uuid(),id,'P88','历史患者','未知',42 FROM hospitals`
    await db.$executeRaw`INSERT INTO role_policies(role,denied) SELECT code,'["个人测试限制"]'::jsonb FROM roles`
    await db.$executeRaw`INSERT INTO users(id,login,"passwordHash",name,role) VALUES(gen_random_uuid(),'901','old','历史医生','DOCTOR'),(gen_random_uuid(),'902','old','历史护士','NURSE')`
    await db.$executeRaw`INSERT INTO user_departments("userId","departmentId") SELECT u.id,d.id FROM users u CROSS JOIN departments d`
    await db.$executeRaw`INSERT INTO encounters(id,number,"patientId","departmentId","doctorId","startedAt") SELECT gen_random_uuid(),'9901',p.id,d.id,u.id,now() FROM patients p,departments d,users u WHERE u.login='901'`
    await db.$executeRaw`INSERT INTO care_assignments("encounterId","departmentId","nurseId") SELECT e.id,e."departmentId",u.id FROM encounters e,users u WHERE u.login='902'`
    deploy()
    const { seed } = await import('../apps/api/src/modules/operations/fixtures')
    await seed(db, '123456', false)
    assert.equal(await db.role.count(), 5)
    assert.equal(await db.policy.count(), 5)
    assert.deepEqual((await db.policy.findUniqueOrThrow({ where: { role: 'DOCTOR' } })).denied, [
      '个人测试限制',
    ])
    const old = await db.patient.findFirstOrThrow({
      where: { number: 'P88' },
      include: { account: true, encounters: { include: { care: true } } },
    })
    assert.equal(old.birthDate, null)
    assert.equal(old.age, 42)
    assert.equal(old.account, null)
    assert.equal(old.encounters[0]?.care.length, 1)
    assert.equal(old.encounters[0]?.registrationId, null)
  })
})

test('PostgreSQL · 7.1 窗口排班旧库升级、并发约束与应用账号权限', async () => {
  await isolated(async (owner) => {
    const tmp = mkdtempSync(resolve('node_modules/hos-window-upgrade-'))
    try {
      cpSync(join(root, 'schema.prisma'), join(tmp, 'schema.prisma'))
      for (const path of readdirSync(join(root, 'migrations'))) {
        if (path === 'migration_lock.toml' || path < '202612240001_window_schedule_foundation')
          cpSync(join(root, 'migrations', path), join(tmp, 'migrations', path), { recursive: true })
      }
      deploy(tmp)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    const { seed } = await import('../apps/api/src/modules/operations/fixtures')
    await seed(owner, '123456', false)
    const { id: departmentId } = await owner.department.findUniqueOrThrow({
      where: { code: 'heart' },
    })
    const { id: createdBy } = await owner.user.findUniqueOrThrow({ where: { login: '10001' } })
    const staff = []
    for (const login of ['20001', '20002']) {
      const { id } = await owner.user.create({
        data: {
          login,
          role: 'CASHIER',
          name: '模拟收费员',
          passwordHash: 'disabled',
          members: { create: { departmentId } },
        },
      })
      staff.push({ id })
    }
    // 必须用旧版列创建样本，当前 Prisma 客户端会主动写入新增字段的默认值。
    const windowId = randomUUID()
    await owner.$executeRaw`INSERT INTO cashier_windows (id,name,"departmentId")
      VALUES (${windowId}::uuid,'旧收费窗口',${departmentId}::uuid)`
    for (const { id } of staff)
      await owner.$executeRaw`INSERT INTO "_CashWindowToUser" ("A","B") VALUES (${windowId}::uuid,${id}::uuid)`
    const oldPolicy = await owner.policy.findUniqueOrThrow({ where: { role: 'CASHIER' } })
    deploy()
    const db = new PrismaClient()
    try {
      const w = await db.cashWindow.findUniqueOrThrow({
        where: { id: windowId },
        include: { staff: true },
      })
      assert.equal(w.scheduleEnabled, false)
      assert.match(w.code!, /^CK-[A-F0-9]{12}$/)
      await assert.rejects(
        db.cashWindow.create({ data: { departmentId, name: '冲突窗口', code: w.code } }),
        { code: 'P2002' },
      )
      assert.equal(w.staff.length, 2)
      assert.deepEqual(await db.policy.findUniqueOrThrow({ where: { role: 'CASHIER' } }), oldPolicy)
      execFileSync(process.execPath, ['packages/database/verify.mjs'], { stdio: 'inherit' })
      const second = await db.cashWindow.create({
        data: { departmentId, name: '第二窗口', staff: { connect: staff } },
      })
      const startAt = new Date(Date.now() + 86400000)
      const endAt = new Date(+startAt + 3600000)
      const data = {
        windowId,
        departmentId,
        createdBy,
        startAt,
        endAt,
        cashierId: staff[0]!.id,
        shiftName: '模拟班次',
      }
      const races = await Promise.allSettled(
        staff.map(({ id }) => db.cashWindowSchedule.create({ data: { ...data, cashierId: id } })),
      )
      assert.equal(races.filter((r) => r.status === 'fulfilled').length, 1)
      const winner = await db.cashWindowSchedule.findFirstOrThrow()
      const cashierId = winner.cashierId
      const other = staff.find((s) => s.id !== cashierId)!.id
      await assert.rejects(
        db.cashWindowSchedule.create({ data: { ...data, windowId: second.id, cashierId } }),
      )
      await db.cashWindowSchedule.create({
        data: { ...data, cashierId: other, position: 'REVIEW' },
      })
      await db.cashWindowSchedule.create({
        data: { ...data, cashierId, startAt: endAt, endAt: new Date(+endAt + 3600000) },
      })
      const scheduleId = winner.id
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
      await db.cashWindowSchedule.update({
        where,
        data: { status: 'IN_PROGRESS', duty: 'ON_DUTY' },
      })
      await assert.rejects(db.cashWindowSchedule.update({ where, data: { windowId: second.id } }))
      const event = await db.cashierAttendance.create({
        data: { scheduleId, event: 'SIGN_IN', requestId: randomUUID() },
      })
      await assert.rejects(
        db.cashierAttendance.update({ where: { id: event.id }, data: { reason: '禁止修改' } }),
      )
      await assert.rejects(
        db.cashierAttendance.create({
          data: { scheduleId, event: 'SIGN_IN', requestId: randomUUID() },
        }),
      )
      await assert.rejects(
        db.cashierShiftClosing.create({
          data: {
            scheduleId,
            received: 20,
            refunded: 5,
            net: 20,
            actualCash: 15,
            expectedCash: 15,
            difference: 0,
            snapshot: {},
          },
        }),
      )
      await db.cashWindowSchedule.update({
        where,
        data: { status: 'COMPLETED', duty: 'SIGNED_OUT' },
      })
      await assert.rejects(
        db.cashWindowSchedule.update({ where, data: { status: 'PUBLISHED', duty: 'WAITING' } }),
      )
    } finally {
      await db.$disconnect()
    }
  })
})

test('PostgreSQL · 8.1 知识库旧库升级、权限及后台依赖', async () => {
  await isolated(async (owner) => {
    const tmp = mkdtempSync(resolve('node_modules/hos-knowledge-upgrade-'))
    try {
      cpSync(join(root, 'schema.prisma'), join(tmp, 'schema.prisma'))
      for (const path of readdirSync(join(root, 'migrations'))) {
        if (path === 'migration_lock.toml' || path < '202612260001_knowledge_foundation')
          cpSync(join(root, 'migrations', path), join(tmp, 'migrations', path), { recursive: true })
      }
      deploy(tmp)
      const { upgradeKnowledge } = await import('./knowledge-postgres')
      await upgradeKnowledge(owner, () => deploy())
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

test('PostgreSQL · 8.2 知识库并发变更与授权查询', async (t) => {
  await isolated(async () => {
    deploy()
    await t.test('8.2 · 应用账号执行授权、检索、版本冲突与停用', async (ctx) => {
      const flag = process.env.KNOWLEDGE_ENABLED
      process.env.KNOWLEDGE_ENABLED = '1'
      ctx.after(() => {
        if (flag === undefined) delete process.env.KNOWLEDGE_ENABLED
        else process.env.KNOWLEDGE_ENABLED = flag
      })
      const { session, db } = await startHospital(ctx, false)
      const head = await session('10023')
      const doctor = await session('10021')
      const outside = await session('10024')
      const list = '/knowledge/bases'
      const { id: departmentId } = await db.department.findUniqueOrThrow({ where: { code: 'heart' } })
      const { id } = await head(list, 'POST', { name: '科内资料', type: 'DEPARTMENT', tags: ['入职'] })
      const path = list + '/' + id
      const updates = await Promise.all(
        ['培训', '流程'].map((name) =>
          head(path, 'PATCH', { name, expectedVersion: 1 }, [200, 409]),
        ),
      )
      assert.deepEqual(updates.sort(), [200, 409])
      await head(path + '/permissions', 'PUT', {
        expectedVersion: 2,
        rules: [
          { subjectType: 'STAFF', roleCode: 'DOCTOR', departmentId, action: 'READ', effect: 'ALLOW' },
        ],
      })
      await head(path + '/status', 'POST', { expectedVersion: 3, active: true })
      assert.equal((await doctor(list + '?q=入职')).total, 1)
      assert.equal((await outside(list + '?q=入职')).total, 0)
      await head(path + '/status', 'POST', { expectedVersion: 4, active: false })
      await doctor(path, 'GET', undefined, 404)
      assert.equal((await doctor(list)).total, 0)
      assert.equal((await head(list + '?manage=1&active=0')).total, 1)
    })
  })
})

test('PostgreSQL · 空库联调', async (t) => {
  await isolated(async (owner) => {
    deploy()
    await t.test('按岗位配置窗口、价目和双端号源', async (ctx) => {
      const simulatedDay = new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10)
      ctx.mock.timers.enable({ apis: ['Date'], now: Date.parse(simulatedDay + 'T09:00:00+08:00') })
      const { session, db, url, localDay } = await startHospital(ctx, false)
      const { seed } = await import('../apps/api/src/modules/operations/fixtures')
      await seed(db, '123456', false)
      assert.equal(await db.hospital.count(), 1)
      assert.equal(await db.role.count(), 5)
      const [priv] = await db.$queryRaw<
        { write: boolean }[]
      >`SELECT has_table_privilege(current_user,'roles','INSERT,UPDATE,DELETE') AS write`
      assert.equal(priv?.write, false)
      const logins = await Promise.allSettled([
        session('10001'),
        session('10023'),
        session('10028'),
        session('10022'),
      ] as const)
      function completed<T>(result: PromiseSettledResult<T>) {
        if (result.status === 'rejected') throw result.reason
        return result.value
      }
      const admin = completed(logins[0]),
        head = completed(logins[1]),
        doctor = completed(logins[2]),
        nurse = completed(logins[3])
      assert.equal(await db.membership.count({ where: { user: { login: '10021' } } }), 2)
      const action = '/outpatient/actions/'
      for (const login of ['20001', '20002'])
        await admin('/users', 'POST', {
          login,
          name: '窗口' + login,
          role: '收费员',
          phone: '',
          password: '123456',
          departments: ['heart'],
          active: true,
        })
      const cashier = await session('20001'),
        second = await session('20002')
      assert.deepEqual(await cashier('/cashier/windows'), [])
      for (const login of ['20001', '20002'])
        await admin(action + 'window', 'POST', {
          name: '窗口' + login,
          active: true,
          code: 'ck-' + login,
          location: '门诊一楼',
          serviceType: '综合服务窗口',
          serviceHours: '20:00-08:00',
          staff: [login],
          dept: 'heart',
        })
      const w = (await admin('/outpatient/windows')).list.find(
        (x: { name: string }) => x.name === '窗口20001',
      )
      assert.equal(w.code, 'CK-20001')
      assert.equal(w.serviceHours, '20:00-08:00')
      const windowId = w.id
      const post = (a: string, body: object, status = 201, key: string = randomUUID()) =>
        cashier('/cashier/' + a, 'POST', { windowId, ...body }, status, key)
      const query = 'P1001'
      await second('/cashier/lookup', 'POST', { windowId, query }, 404)
      await doctor('/cashier/windows', 'GET', undefined, 403)
      await nurse('/outpatient/finance', 'GET', undefined, 403)
      const config = { id: w.id, name: w.name, dept: 'heart', staff: ['20001'] }
      await admin(action + 'window', 'POST', {
        ...config,
        expectedVersion: w.version,
        active: false,
        staff: [],
      })
      await post('lookup', { query }, 404)
      await admin(action + 'window', 'POST', {
        ...config,
        expectedVersion: w.version + 1,
        active: true,
      })
      const policy = await db.policy.findUniqueOrThrow({ where: { role: 'CASHIER' } })
      await db.policy.update({
        where: { role: 'CASHIER' },
        data: { denied: ['新增患者', '账号激活', '退费确认'] },
      })
      assert.equal((await post('lookup', { query })).patient.number, query)
      await post('create', {}, 403)
      await db.policy.update({ where: { role: 'CASHIER' }, data: { denied: policy.denied! } })
      const before = await post('schedule', { query })
      assert.ok(before.doctors.length > 0)
      assert.deepEqual(before.slots, [])
      const charge = {
        code: 'TEST01',
        name: '联调挂号',
        price: 1000,
        unit: '次',
        active: true,
        kind: '挂号费',
      }
      await admin(action + 'price', 'POST', charge)
      const item = await db.chargeItem.findUniqueOrThrow({ where: { code: charge.code } })
      const day = localDay()
      assert.equal((await admin('/me')).businessDay, day)
      const overview = await head('/reports/department?view=overview')
      assert.equal(overview.to, day)
      assert.equal(overview.trend.length, 7)
      const shift = await head('/schedules', 'POST', { staff: '10028', day, period: '中班' })
      const slot = await head(action + 'slot', 'POST', {
        shiftId: shift.id,
        itemId: item.id,
        room: '模拟诊室',
        start: '08:00',
        end: '11:00',
        capacity: 1,
      })
      assert.deepEqual((await post('schedule', { query })).slots, [])
      await head(action + 'source', 'POST', { id: slot.id, action: '发布', expectedVersion: 1 })
      const schedule = await post('schedule', { query })
      assert.equal(schedule.slots[0].remaining, 1)
      assert.equal(await owner.clinicSlot.count(), 1)
      const linkInfo = {
        name: '窗口患者',
        sex: '女',
        birthDate: '1995-03-02',
        documentType: '护照',
        document: 'T0001002',
        phone: '',
      }
      const { proof } = await post('duplicate', linkInfo)
      const createKey = randomUUID(),
        body = { ...linkInfo, proof }
      // AC-15、19：撤销查档后联动隐藏建档和激活，恢复后两个请求同时建档。
      await db.policy.update({ where: { role: 'CASHIER' }, data: { denied: ['患者查档'] } })
      const restricted = await cashier('/me')
      for (const page of ['患者查档', '新增患者', '账号激活'])
        assert.ok(!restricted.permissions.includes(page))
      await post('duplicate', linkInfo, 403)
      await post('create', body, 403, createKey)
      await post('activate', { query: 'P1001' }, 403)
      await db.policy.update({ where: { role: 'CASHIER' }, data: { denied: [] } })
      const parallel = await Promise.all(
        [createKey, randomUUID()].map((k) =>
          cashier('/cashier/create', 'POST', { windowId, ...body }, [201, 409], k),
        ),
      )
      assert.ok(parallel.includes(201))
      const filed = await post('create', body, 201, createKey)
      assert.equal(await db.patient.count({ where: { name: linkInfo.name } }), 1)
      const replay = await post('create', body, 201, createKey)
      assert.equal(filed.id, replay.id)
      await post('create', { ...body, name: '改动' }, 409, createKey)
      await db.policy.update({ where: { role: 'CASHIER' }, data: { denied: ['新增患者'] } })
      await post('create', body, 403, createKey)
      await db.policy.update({ where: { role: 'CASHIER' }, data: { denied: [] } })
      const { code: activation } = await post('activate', {
        query: filed.id,
        verified: true,
        document: linkInfo.document,
      })
      async function register(phone: string, link: object = {}) {
        let cookie = '',
          csrf = '',
          code = ''
        async function portal(
          path: string,
          payload?: object,
          status: number | number[] = payload ? 201 : 200,
          key: string = randomUUID(),
        ) {
          const res = await fetch(url + '/patient/' + path, {
            method: payload ? 'POST' : 'GET',
            headers: {
              origin: 'http://localhost:3000',
              cookie,
              'x-csrf-token': csrf,
              'content-type': 'application/json',
              'idempotency-key': key,
            },
            body: JSON.stringify(payload),
          })
          const json = await res.json()
          if (Array.isArray(status)) {
            assert.ok(status.includes(res.status), path + ' ' + res.status)
            return res.status
          }
          assert.equal(res.status, status, path + ' ' + (json.message ?? ''))
          if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0]!
          if (json.data?.csrf) csrf = json.data.csrf
          return json.data
        }
        const log = console.info
        try {
          console.info = (line: string) => {
            code = line.match(/验证码 (\d{6})/)?.[1] ?? ''
          }
          await portal('auth/code', { phone })
        } finally {
          console.info = log
        }
        assert.match(code, /^\d{6}$/)
        await portal('auth/register', {
          phone,
          password: 'abc123',
          confirm: 'abc123',
          code,
          ...link,
        })
        const state = await portal('state')
        return { portal, state }
      }
      const { portal, state } = await register('13900000071')
      assert.equal(state.patient.age, null)
      await portal('identity', { name: '自助患者', birthDate: '1993-01-01', sex: '男' })
      assert.deepEqual(state.slots, schedule.slots)
      const book = { id: slot.id, version: state.slots[0].version }
      const key = randomUUID()
      const booked = await portal('book', book, 201, key)
      assert.deepEqual(await portal('book', book, 201, key), booked)
      await portal('book', { ...book, version: 99 }, 409, key)
      const { sweepExpired } = await import('../apps/api/src/modules/operations/expiry')
      await db.registration.update({
        where: { number: booked.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      })
      await sweepExpired(db)
      await sweepExpired(db)
      assert.equal(
        await db.audit.count({ where: { target: booked.id, action: '超时释放号源' } }),
        1,
      )
      assert.equal((await portal('state')).slots[0].remaining, 1)
      const latest = (await portal('state')).slots[0]
      const secondWindow = (await second('/cashier/windows'))[0].id
      const contenders = await Promise.all([
        cashier(
          '/cashier/book',
          'POST',
          { query: filed.id, windowId, id: slot.id, version: latest.version },
          [201, 409],
        ),
        second(
          '/cashier/book',
          'POST',
          {
            query,
            windowId: secondWindow,
            id: slot.id,
            version: latest.version,
          },
          [201, 409],
        ),
      ])
      assert.deepEqual(contenders.sort(), [201, 409])
      const winner = await db.registration.findFirstOrThrow({
        where: { activeKey: { not: null } },
        include: { patient: true },
      })
      assert.equal(await db.bill.count({ where: { registrationId: winner.id } }), 1)
      await post('cancel', { query: winner.patient.number, id: winner.id })
      const current = (await portal('state')).slots[0]
      await portal('book', { id: slot.id, version: current.version })
      const due = (await portal('state')).bills.find(
        (x: { status: string }) => x.status === '待缴费',
      )
      const pay = { id: due.id, amount: due.amount, channel: '微信' }
      const paymentKey = randomUUID()
      await portal('paymentResult', pay, 409, paymentKey)
      await portal('pay', { ...pay, amount: 1 }, 409)
      const result = await portal('pay', pay, 201, paymentKey)
      assert.deepEqual(await portal('pay', pay, 201, paymentKey), result)
      assert.deepEqual(await portal('paymentResult', pay, 201, paymentKey), result)
      await portal('paymentResult', { ...pay, channel: '支付宝' }, 409, paymentKey)
      assert.equal(await db.payment.count({ where: { billId: due.id } }), 1)
      const reg = (await portal('state')).registrations.find(
        (r: { status: string }) => r.status === '待就诊',
      )
      const arrival = { id: reg.id, number: reg.number }
      await nurse(action + 'checkin', 'POST', arrival, 403)
      await head(action + 'qualify', 'POST', {
        login: '10022',
        triage: true,
        examAllowed: true,
        expectedVersion: 1,
      })
      await nurse(action + 'checkin', 'POST', { ...arrival, number: 'GH00000000' }, 404)
      // 常规联调覆盖自助报到，压力联调走护士报到。两端均需防止重复生成就诊。
      const arrivals = await Promise.all(
        [1, 2].map(() =>
          stress
            ? nurse(action + 'checkin', 'POST', arrival, [201, 409])
            : portal('checkin', { id: reg.id }, [201, 409]),
        ),
      )
      assert.deepEqual(arrivals.sort(), [201, 409])
      if (stress) await portal('checkin', { id: reg.id }, 409)
      else await nurse(action + 'checkin', 'POST', arrival, 409)
      assert.equal(await db.encounter.count({ where: { registrationId: reg.id } }), 1)
      const visit = await db.encounter.findUniqueOrThrow({ where: { registrationId: reg.id } })
      const number = visit.number
      await head('/outpatient/assign', 'POST', { number, login: '10022' })
      await doctor(action + 'encounter', 'POST', { number, action: '叫号' })
      const base = '/encounters/' + number + '/'
      await doctor(base + 'start', 'POST', {})
      // AC-34：自测与护理记录分源展示，拒绝覆盖来源和跨人查询。
      await nurse(base + 'vital-signs', 'POST', {
        temperature: 36.4,
        pulse: 71,
        systolic: 120,
        diastolic: 80,
        weight: 65,
        heartRate: 72,
        glucose: 5.4,
        measuredAt: new Date().toISOString(),
      })
      const measurements = {
        '体温（℃）': '36.6',
        '收缩压（毫米汞柱）': '110',
        '舒张压（毫米汞柱）': '70',
        '体重（千克）': '62',
        '心率（次/分）': '70',
        '血糖（毫摩尔/升）': '5.5',
      }
      await portal('reading', { ...measurements, source: '医护录入' }, 400)
      await portal('reading', measurements)
      const health = await portal('state?section=health')
      assert.equal(health.readings.length, 2)
      const bySource = Object.fromEntries(
        health.readings.map((r: { source: string; details: object }) => [r.source, r.details]),
      )
      assert.equal(bySource.医护录入['体温（℃）'], 36.4)
      for (const [field, value] of Object.entries(measurements)) {
        assert.equal(bySource.本人填写[field], Number(value))
        assert.ok(Number.isFinite(bySource.医护录入[field]))
      }
      for (const kind of ['诊疗费', '检查费', '药品费', '护理费', '检验费']) {
        await admin(action + 'price', 'POST', {
          ...charge,
          code: 'X' + kind.charCodeAt(1),
          kind,
          name: '模拟' + kind,
        })
      }
      const ref = (kind: string) => 'X' + kind.charCodeAt(1) + ':1'
      const consult = { item: ref('诊疗费'), number, quantity: 2 },
        chargeKey = randomUUID()
      await nurse(action + 'consultation', 'POST', consult, 403)
      await doctor(action + 'consultation', 'POST', { ...consult, price: 1 }, 400)
      const c = await doctor(action + 'consultation', 'POST', consult, 201, chargeKey)
      assert.equal(
        (await doctor(action + 'consultation', 'POST', consult, 201, chargeKey)).id,
        c.id,
      )
      assert.equal((await doctor('/outpatient/consultations', 'POST', { number }))[0].amount, 2000)
      await doctor(base + 'records', 'POST', {
        expectedVersion: 0,
        complaint: '测试',
        diagnosis: '测试',
        submitted: true,
      })
      await doctor(action + 'record', 'POST', { number, action: '发布', version: 1 })
      const exam = await doctor(base + 'exam-requests', 'POST', {
        item: ref('检查费'),
        category: '检查',
        purpose: '测试',
      })
      await doctor(base + 'exam-requests', 'POST', {
        item: ref('检验费'),
        category: '检验',
        purpose: '模拟检验',
      })
      await doctor(base + 'orders', 'POST', { item: ref('护理费'), content: '模拟护理' })
      await nurse(action + 'exam', 'POST', { id: exam.id, expectedVersion: 1, action: '开始' }, 409)
      const rx = await doctor(base + 'prescriptions', 'POST', {
        items: [
          {
            item: ref('药品费'),
            quantity: 2,
            directions: '模拟用法',
            dose: '模拟用量',
            frequency: '模拟频次',
          },
        ],
      })
      const personal = { query: state.patient.number }
      const list = await post('orders', personal)
      assert.equal(list.bills.length, 5)
      assert.equal((await post('orders', { query: number.toLowerCase() })).bills.length, 5)
      for (const b of list.bills) assert.match(b.number, /^SF[0-9A-F]{16}$/)
      // 在隔离库中模拟升级前生成的收费单，验证历史流水也能搜索。
      const legacyNumber = 'SFabcdef0123456789'
      await owner.bill.update({ where: { id: list.bills[0].id }, data: { number: legacyNumber } })
      for (const b of list.bills) {
        const payment = { ...personal, id: b.id, amount: b.amount, channel: '现金' }
        await post('claim', { ...personal, id: b.id })
        const payKey = randomUUID()
        const paid = await post('pay', payment, 201, payKey)
        assert.deepEqual(await post('paymentResult', payment, 201, payKey), paid)
        assert.deepEqual(await post('pay', payment, 201, payKey), paid)
      }
      await nurse(action + 'exam', 'POST', { id: exam.id, expectedVersion: 1, action: '开始' })
      assert.ok(
        (await portal('state')).history[0].reports.some(
          (r: { status: string }) => r.status === '检查中',
        ),
      )
      await nurse(action + 'exam', 'POST', {
        id: exam.id,
        expectedVersion: 2,
        action: '执行',
        text: '模拟完成',
      })
      await doctor(action + 'report', 'POST', {
        id: exam.id,
        expectedVersion: 3,
        action: '发布',
        text: '模拟报告',
      })
      const { dispense, verifyReturn } = await import('./simulated-pharmacy')
      await dispense(db, rx.id)
      await assert.rejects(dispense(db, rx.id))
      const after = await portal('state')
      const release = after.history[0].reports.find((r: { release?: string }) => r.release).release
      assert.equal(after.history[0].prescriptions[0].status, '已取药')
      assert.match(
        after.history[0].prescriptions[0].medicines[0].directions,
        /模拟用法.*模拟用量.*模拟频次/,
      )
      assert.equal((await portal('report', { id: release })).text, '模拟报告')
      if (phase5) {
        // 对象存储签名使用真实时间，业务联调其余步骤继续使用模拟出诊日。
        const simulatedNow = Date.now()
        ctx.mock.timers.reset()
        const path = '/outpatient/reports/' + exam.id + '/4/attachment'
        const upload = (text: string) => {
          const form = new FormData()
          form.set('file', new Blob([text], { type: 'application/pdf' }), '模拟报告.pdf')
          return form
        }
        const fixture = '%PDF-1.4\n% synthetic sample\n%%EOF'
        await doctor(path, 'POST', upload('不允许的文件'), 400)
        await nurse(path, 'POST', upload(fixture), 403)
        const endpoint = process.env.MINIO_ENDPOINT
        try {
          process.env.MINIO_ENDPOINT = 'http://127.0.0.1:1'
          await doctor(path, 'POST', upload(fixture), 503)
          assert.equal(await db.reportAttachment.count(), 0)
          assert.ok((await portal('report', { id: release })).text)
          assert.equal((await admin('/health/details')).services.storage, false)
        } finally {
          process.env.MINIO_ENDPOINT = endpoint
        }
        assert.equal((await admin('/health/details')).services.storage, true)
        const file = await doctor(path, 'POST', upload(fixture))
        const stored = await db.reportAttachment.findUniqueOrThrow({ where: { id: file.id } })
        const { storage } = await import('../apps/api/src/modules/operations/attachments')
        const { client, bucket } = storage()
        ctx.after(async () => {
          ctx.mock.timers.reset()
          await client.removeObject(bucket, stored.objectKey)
        })
        assert.equal((await doctor(path)).content, Buffer.from(fixture).toString('base64'))
        await admin(path, 'GET', undefined, 403)
        assert.equal(
          (await portal('attachment', { id: release })).content,
          Buffer.from(fixture).toString('base64'),
        )
        await doctor(path, 'POST', upload(fixture), 409)
        ctx.mock.timers.enable({ apis: ['Date'], now: simulatedNow })
      }
      await doctor(action + 'cancelConsultation', 'POST', { id: c.id, number, reason: '模拟撤销' })
      const eligible = (await post('eligible', personal)).bills[0]
      const refund = await post('refund', {
        ...personal,
        id: eligible.id,
        quantities: [1],
        reason: '测试部分退',
      })
      assert.equal((await post('eligible', personal)).bills[0].remaining[0], 1)
      await post('review', { id: refund.id, approve: true }, 403)
      await admin(action + 'window', 'POST', {
        ...config,
        active: true,
        staff: ['20001', '20002'],
        expectedVersion: w.version + 2,
      })
      await second('/cashier/review', 'POST', { windowId, id: refund.id, approve: true })
      const rxBill = await db.bill.findUniqueOrThrow({ where: { entryId: rx.id } })
      const returned = { ...personal, id: rxBill.id, quantities: [1], reason: '模拟退药' }
      await post('refund', returned, 409)
      await assert.rejects(verifyReturn(db, rx.id, [3], '超过数量'))
      await verifyReturn(db, rx.id, [1], '模拟药房回执')
      await assert.rejects(verifyReturn(db, rx.id, [2], '重复核验'))
      await post('refund', { ...returned, quantities: [2] }, 400)
      const rejected = await post('refund', returned)
      await second('/cashier/review', 'POST', { windowId, id: rejected.id, approve: false })
      const refundKeys = [randomUUID(), randomUUID()]
      const requests = await Promise.all(
        refundKeys.map((k) =>
          cashier('/cashier/refund', 'POST', { windowId, ...returned }, [201, 409], k),
        ),
      )
      assert.deepEqual([...requests].sort(), [201, 409])
      const accepted = await post('refund', returned, 201, refundKeys[requests.indexOf(201)]!)
      assert.equal(await db.refund.count({ where: { billId: rxBill.id, status: '待审核' } }), 1)
      const reviewKey = randomUUID()
      const review = { windowId, id: accepted.id, approve: true }
      const approved = await second('/cashier/review', 'POST', review, 201, reviewKey)
      assert.deepEqual(await second('/cashier/review', 'POST', review, 201, reviewKey), approved)
      assert.equal(
        (await db.bill.findUniqueOrThrow({ where: { id: rxBill.id } })).status,
        '部分退费',
      )
      await post('refund', returned, 409)
      const closing = await post('closing', {})
      const closeKey = randomUUID(),
        confirm = { day, stamp: closing.stamps[day], cash: 7000 }
      await post('close', { ...confirm, cash: 1 }, 409)
      const closeKeys = [closeKey, randomUUID()]
      const submissions = await Promise.all(
        closeKeys.map((k) =>
          cashier('/cashier/close', 'POST', { windowId, ...confirm }, [201, 409], k),
        ),
      )
      assert.deepEqual([...submissions].sort(), [201, 409])
      const done = await post('close', confirm, 201, closeKeys[submissions.indexOf(201)]!)
      assert.equal(await db.closing.count({ where: { actor: '20001', day, windowId } }), 1)
      assert.ok((await db.closing.findUniqueOrThrow({ where: { id: done.id } })).snapshot)
      const loadSlot = () => db.clinicSlot.findUniqueOrThrow({ where: { id: slot.id } })
      await head(action + 'source', 'POST', {
        action: '调整',
        id: slot.id,
        capacity: 2,
        expectedVersion: (await loadSlot()).version,
      })
      const windowPost = (a: string, data: object = {}) =>
        second('/cashier/' + a, 'POST', { windowId: secondWindow, query: filed.id, ...data })
      const windowBook = await windowPost('book', {
        id: slot.id,
        version: (await loadSlot()).version,
      })
      const windowPay = async () => {
        const bills = (await windowPost('orders')).bills
        assert.equal(bills.length, 1)
        const b = bills[0]
        if (!b.claimed) await windowPost('claim', { id: b.id })
        await windowPost('pay', { id: b.id, amount: b.amount, channel: '银行卡' })
      }
      await windowPay()
      const visit2 = await db.encounter.findFirstOrThrow({
        where: { registration: { number: windowBook.id } },
      })
      const base2 = '/encounters/' + visit2.number + '/'
      await doctor(action + 'encounter', 'POST', { number: visit2.number, action: '叫号' })
      await doctor(base2 + 'start', 'POST', {})
      await doctor(action + 'consultation', 'POST', { ...consult, number: visit2.number })
      await windowPay()
      await doctor(base2 + 'records', 'POST', {
        expectedVersion: 0,
        complaint: '模拟',
        diagnosis: '模拟',
        submitted: true,
      })
      await doctor(action + 'record', 'POST', { number: visit2.number, action: '发布', version: 1 })
      const linked = await register('13900000072', { number: filed.id, activation })
      assert.equal(linked.state.patient.number, filed.id)
      assert.equal(linked.state.history.length, 1)
      assert.deepEqual((await linked.portal('state?section=health')).readings, [])
      await linked.portal('profile', { profile: { 提醒: '关闭' }, notify: false })
      const muted = await linked.portal('state')
      assert.equal(muted.notify, false)
      assert.deepEqual(muted.payments, linked.state.payments)
      assert.equal((await portal('state')).notify, true)
      assert.equal(linked.state.payments.length, 2)
      const published = await linked.portal('report', { id: linked.state.history[0].record })
      assert.match(published.text, /模拟/)
      await linked.portal('report', { id: release }, 404)
      await linked.portal('attachment', { id: release }, 404)
      assert.equal(await db.portalAccount.count(), 2)
      // 同一份账单同时在窗口和患者端提交，只允许一份收费和一张票。
      await doctor(action + 'consultation', 'POST', {
        ...consult,
        number: visit2.number,
        quantity: 1,
      })
      const due2 = (await windowPost('orders')).bills[0]
      await windowPost('claim', { id: due2.id })
      const payment2 = { id: due2.id, amount: due2.amount, channel: '微信' }
      const results = await Promise.all([
        linked.portal('pay', payment2, [201, 409]),
        second(
          '/cashier/pay',
          'POST',
          { ...payment2, query: filed.id, windowId: secondWindow },
          [201, 409],
        ),
      ])
      assert.deepEqual(results.sort(), [201, 409])
      const receipts = await db.payment.findMany({ where: { billId: due2.id } })
      assert.equal(receipts.length, 1)
      assert.ok(receipts[0]?.ticket)
      await portal('pay', payment2, 404)
      await doctor(action + 'report', 'POST', {
        id: exam.id,
        expectedVersion: 4,
        action: '撤回',
        text: '模拟更正',
      })
      await portal('report', { id: release }, 404)
      await portal('attachment', { id: release }, 404)
      await doctor(action + 'report', 'POST', {
        id: exam.id,
        expectedVersion: 5,
        action: '发布',
        text: '更正后的报告',
      })
      const revised = (await portal('state')).history[0].reports.find(
        (x: { release?: string }) => x.release,
      )
      assert.notEqual(revised.release, release)
      assert.equal(revised.unread, true)
      for (let i = 0; i < 2; i++)
        assert.equal((await portal('report', { id: revised.release })).text, '更正后的报告')
      assert.equal(
        (await portal('state')).history[0].reports.some((x: { unread: boolean }) => x.unread),
        false,
      )
      const home = await portal('state?section=home')
      assert.equal(home.summaryCounts.unread, 0)
      assert.equal(home.summaryCounts.due, 0)
      assert.equal(home.payments.length + home.readings.length + home.slots.length, 0)
      assert.equal((await portal('state?section=history&page=1&pageSize=6')).total, 1)
      assert.equal((await portal('state?section=booking')).history.length, 0)
      await nurse('/audits', 'GET', undefined, 403)
      await doctor('/health/details', 'GET', undefined, 403)
      assert.equal((await admin('/health/details')).services.database, true)
      const logs = await admin('/audits?kind=登录&keyword=10001')
      assert.ok(logs.items[0].requestId)
      assert.equal((await admin('/audits?requestId=' + logs.items[0].requestId)).total, 1)
      assert.ok('今日出诊' in (await doctor('/reports/workload')))
      assert.ok('在护患者' in (await nurse('/reports/workload')))
      await head('/reports/workload', 'GET', undefined, 403)
      const allPayments = (await post('history', {})).payments
      assert.ok(allPayments.length > 1)
      const legacyPayments = allPayments.filter(
        (row: { number: string }) => row.number === legacyNumber,
      )
      assert.ok(legacyPayments.length)
      for (const keyword of [
        legacyNumber,
        legacyNumber.toUpperCase(),
        legacyNumber.toLowerCase(),
        'AbCdEf0123',
      ]) {
        assert.deepEqual((await post('history', { keyword })).payments, legacyPayments)
        assert.deepEqual((await post('tickets', { keyword })).payments, legacyPayments)
      }
      const firstPage = await post('history', { page: '1', pageSize: '1' })
      assert.equal(firstPage.total, allPayments.length)
      assert.equal(firstPage.payments.length, 1)
      for (const row of allPayments) {
        const filtered = await post('tickets', {
          keyword: row.ticket,
          day: row.day,
          channel: row.channel,
          status: row.status,
        })
        assert.equal(filtered.total, 1)
        assert.deepEqual(filtered.payments, [row])
      }
      const original = allPayments.find((row: { kind: string }) => row.kind === '收费')
      const print = { id: original.id }
      assert.deepEqual(await post('print', print), { id: original.ticket, reprint: false })
      assert.deepEqual(await post('print', print), { id: original.ticket, reprint: true })
      const printed = await post('tickets', { keyword: original.ticket })
      assert.equal(printed.payments[0].prints.length, 2)
      assert.equal((await post('history', {})).payments.length, allPayments.length)
      if (!stress && (phase5 || process.env.HOS_BENCH)) {
        const optimized = phase5 || process.env.HOS_BENCH === 'after'
        for (const [name, fn] of [
          ['工作区', () => admin('/me')],
          ['患者首页', () => portal(optimized ? 'state?section=home' : 'state')],
          ['挂号查询', () => portal(optimized ? 'state?section=booking' : 'state')],
          ['窗口流水', () => post('history', optimized ? { page: '1', pageSize: '6' } : {})],
          ['审计', () => admin(optimized ? '/audits?page=1&pageSize=6' : '/me')],
        ] as const) {
          await fn()
          const { queryCount } = await import('../apps/api/src/modules/operations/database')
          const initial = queryCount()
          const times: number[] = []
          let bytes = 0
          for (let i = 0; i < 20; i++) {
            const start = performance.now()
            const result = await fn()
            times.push(performance.now() - start)
            bytes += Buffer.byteLength(JSON.stringify(result))
          }
          times.sort((a, b) => a - b)
          console.log(
            '基准',
            name,
            times[9]!.toFixed(1),
            times[18]!.toFixed(1),
            Math.round(bytes / 20),
            '每请求平均 SQL',
            (queryCount() - initial) / 20,
          )
        }
      }
      if (process.env.HOS_BENCH === 'concurrent' || stress) {
        // 仅对新建临时库进行混合读取，不触碰部署库。
        const copies = stress ? 4 : 1
        const durations: number[] = []
        const start = performance.now()
        const batches = await Promise.allSettled(
          [
            () => admin('/me'),
            () => portal('state?section=home'),
            () => portal('state?section=booking'),
            () => post('history', { page: '1', pageSize: '6' }),
            () => admin('/audits?page=1&pageSize=6'),
          ].flatMap((read) =>
            Array.from({ length: copies }, async () => {
              for (let i = 0; i < 20; i++) {
                const begin = performance.now()
                await read()
                durations.push(performance.now() - begin)
              }
            }),
          ),
        )
        for (const batch of batches) if (batch.status === 'rejected') throw batch.reason
        durations.sort((a, b) => a - b)
        assert.equal(durations.length, 100 * copies)
        console.log(
          '并发基准',
          5 * copies,
          '路',
          durations.length,
          '请求 P95（毫秒）',
          durations[95 * copies - 1]!.toFixed(1),
          '每秒请求数',
          ((durations.length * 1000) / (performance.now() - start)).toFixed(1),
        )
      }
      const previous = await admin('/outpatient/config')
      const change = { expectedVersion: previous.version, holdMinutes: 14, checkInMinutes: 35 }
      await admin(action + 'configure', 'POST', change)
      await admin(action + 'configure', 'POST', change, 409)
      assert.equal((await admin('/outpatient/config')).changes.length, previous.changes.length + 1)
      await db.audit.createMany({
        data: Array.from({ length: 160 }, (_, i) => ({
          actor: '模拟',
          role: 'DOCTOR',
          dept: '模拟',
          target: '测试' + i,
          action: '分页测试',
          result: '成功',
        })),
      })
      assert.equal((await admin('/audits?requestId=' + logs.items[0].requestId)).total, 1)
      assert.equal((await admin('/audits?action=分页测试&page=16&pageSize=10')).items.length, 10)
      if (phase5) {
        const { auditPlan, verifySharedState } = await import('./phase5-checks')
        await auditPlan(db, logs.items[0].requestId)
        await verifySharedState(url)
      }
    })
  })
})
