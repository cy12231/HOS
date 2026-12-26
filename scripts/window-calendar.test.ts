import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('7.3 收费窗口排班和日历', async (t) => {
  const { db, session, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const admin = await session('10001'),
    cashier = await session('20001'),
    reviewer = await session('20002'),
    head = await session('10023'),
    outside = await session('10032'),
    doctor = await session('10021')
  const prefix = '/outpatient/actions/'
  const d = (i: number) => localDay(new Date(Date.now() + 86400000 * i))
  const range = (a = 1, b = 14) => '/outpatient/window-calendar?from=' + d(a) + '&to=' + d(b)
  const desk = await db.cashWindow.findUniqueOrThrow({ where: { name: '门诊一号窗口' } })
  const { id: other } = await admin(prefix + 'window', 'POST', {
    name: '夜间窗口',
    serviceHours: '20:00-08:00',
    active: true,
    dept: 'heart',
    staff: ['20001', '20002'],
  })
  const base = {
    windowId: desk.id,
    login: '20001',
    position: 'PRIMARY',
    name: '早班',
    start: '08:00',
    end: '12:00',
    days: [d(1)],
    remark: '仅管理端',
  }
  const draft = (changes: object = {}, status = 201) =>
    admin(prefix + 'shiftDraft', 'POST', { ...base, ...changes }, status)
  const reference = (id: string, expectedVersion = 1) => ({ id, expectedVersion })
  const publish = (id: string, ver = 1, status = 201) =>
    admin(prefix + 'shiftPublish', 'POST', { items: [reference(id, ver)] }, status)
  const policy = async (denied: string[]) =>
    admin('/roles/超级管理员/permissions', 'PUT', {
      denied,
      expectedVersion: (await admin('/me')).policyVersions['超级管理员'],
    })
  const night = { name: '夜班', start: '21:30', end: '05:00', active: true }
  let id = '',
    templateId = ''
  await t.test('模板、只读角色、发布和管理权限分离', async () => {
    await doctor(range(), 'GET', undefined, 403)
    for (const user of [head, cashier, reviewer, outside])
      await user(prefix + 'shiftDraft', 'POST', base, 403)
    await policy(['班次设置'])
    await admin(prefix + 'shiftTemplate', 'POST', night, 403)
    await policy(['收费窗口排班'])
    await admin(range(), 'GET', undefined, 403)
    await draft({}, 403)
    await policy([])
    templateId = (await admin(prefix + 'shiftTemplate', 'POST', night)).id
    await admin(prefix + 'shiftTemplate', 'POST', night, 409)
    await admin(prefix + 'shiftTemplate', 'POST', { ...night, name: '无效', end: night.start }, 400)
  })
  await t.test('草稿隔离、幂等保存、编辑版本校验、冲突与相邻时段', async () => {
    const token = randomUUID()
    id = (await admin(prefix + 'shiftDraft', 'POST', base, 201, token)).id
    assert.equal((await admin(prefix + 'shiftDraft', 'POST', base, 201, token)).id, id)
    assert.equal((await head(range())).rows.length, 0)
    assert.equal((await cashier(range())).rows.length, 0)
    await draft({ login: '20002' }, 409)
    await draft({ position: 'REVIEW' }, 409)
    await draft({ login: '20002', position: 'REVIEW' })
    await draft({ start: '12:00', end: '16:00' })
    await draft({ start: '07:59' }, 409)
    await draft({ login: '10021' }, 409)
    await draft({ days: [d(-1)] }, 409)
    await draft({ days: [d(2), d(2)] }, 400)
    await draft({ ...reference(id), name: '常规早班' })
    await draft({ ...reference(id) }, 409)
    await policy(['发布排班'])
    await publish(id, 2, 403)
    await policy([])
    await publish(id, 1, 409)
    await publish(id, 2)
    await draft({ ...reference(id, 3) }, 409)
  })
  await t.test('发布后仅限本人或当前科室，已发布取消保留痕迹', async () => {
    const list = await cashier(range())
    assert.equal(list.rows.length, 1)
    assert.equal(list.rows[0].remark, undefined)
    assert.equal(list.windows[0].staff, undefined)
    assert.equal((await head(range())).rows[0].id, id)
    assert.equal((await reviewer(range())).rows.length, 0)
    assert.equal((await outside(range())).rows.length, 0)
    assert.equal((await outside(range())).windows.length, 0)
    await admin(range(1, 44), 'GET', undefined, 400)
    const cancel = prefix + 'shiftCancel'
    await admin(cancel, 'POST', { ...reference(id, 3), reason: '' }, 400)
    await policy(['发布排班'])
    await admin(cancel, 'POST', { ...reference(id, 3), reason: '调整' }, 403)
    await policy([])
    await admin(cancel, 'POST', { ...reference(id, 3), reason: '调整' })
    assert.equal((await cashier(range())).rows[0].status, 'CANCELLED')
    await publish(id, 4, 409)
    await draft()
  })
  await t.test('跨日模板、同人跨窗冲突、任职和服务时段', async () => {
    const use = { windowId: other, days: [d(2)], templateId, templateVersion: 1 }
    const n = await draft(use)
    await draft({ windowId: other, days: [d(2)], start: '19:00', end: '22:00' }, 409)
    const { id: third } = await admin(prefix + 'window', 'POST', {
      name: '全天窗口',
      serviceHours: '全天',
      active: true,
      dept: 'heart',
      staff: ['20001'],
    })
    await draft({ windowId: third, days: [d(3)], start: '04:59', end: '05:30' }, 409)
    await draft({ windowId: third, login: '20002', days: [d(3)] }, 409)
    await admin(prefix + 'shiftTemplate', 'POST', {
      ...night,
      ...reference(templateId),
      active: false,
    })
    await draft({ ...use, days: [d(4)] }, 409)
    await publish(n.id)
    await admin(
      prefix + 'window',
      'POST',
      {
        id: other,
        expectedVersion: 1,
        name: '夜间窗口',
        serviceHours: '22:00-08:00',
        active: true,
        dept: 'heart',
        staff: ['20001', '20002'],
      },
      409,
    )
    const next = (await cashier(range(3, 3))).rows[0]
    assert.equal(next.shiftName, '夜班')
    assert.equal(+new Date(next.endAt) - Date.parse(next.startAt), 7.5 * 3600000)
  })
  await t.test('两名收费员并发竞争同一主岗只允许一条，未授权人员和失效任职不得排班', async () => {
    const race = await Promise.all(
      ['20001', '20002'].map((login) =>
        admin(prefix + 'shiftDraft', 'POST', { ...base, login, days: [d(7)] }, [201, 409]),
      ),
    )
    assert.deepEqual(race.sort(), [201, 409])
    const u = await db.user.findUniqueOrThrow({ where: { login: '20002' } })
    await db.membership.updateMany({
      where: { userId: u.id },
      data: { validUntil: new Date(d(15) + 'T10:00:00+08:00') },
    })
    await draft({ login: '20002', days: [d(15)] }, 409)
  })
  await t.test('批量草稿、周复制、发布失败时整批回滚，逐条审计', async () => {
    await draft({ days: [d(4), d(1)] }, 409)
    assert.equal((await admin(range(4, 4))).rows.length, 0)
    const { count } = await draft({ days: [d(4), d(5)] })
    assert.equal(count, 2)
    const { rows } = await admin(range(4, 5))
    const items = rows.map((s: { id: string }) => reference(s.id))
    const copy = prefix + 'shiftCopy'
    assert.equal((await admin(copy, 'POST', { items })).count, 2)
    await admin(copy, 'POST', { items }, 409)
    const copies = await admin(range(11, 12))
    assert.equal(copies.rows.length, 2)
    assert.equal(copies.rows[0].status, 'DRAFT')
    await admin(prefix + 'shiftPublish', 'POST', { items: [...items, reference(id, 4)] }, 409)
    assert.equal((await admin(range(4, 5))).rows[0].status, 'DRAFT')
    await admin(prefix + 'shiftPublish', 'POST', { items })
    assert.equal((await head(range(4, 5))).rows.length, 2)
    for (const item of items)
      assert.equal(
        await db.audit.count({
          where: { target: item.id, action: '发布窗口排班', result: '成功' },
        }),
        1,
      )
  })
})
