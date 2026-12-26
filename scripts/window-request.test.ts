import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { testHospital } from './test-hospital'

test('7.7 收费员调班、换班、请假和审批', async (t) => {
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const base = Date.parse(day + 'T10:00:00+08:00')
  t.mock.timers.enable({ apis: ['Date'], now: base })
  const { db, session, localDay } = await testHospital(t)
  const { seedOutpatient } = await import('./demo-outpatient')
  await seedOutpatient(db)
  const tomorrow = localDay(new Date(base + 86400000))
  const admin = await session('10001'),
    a = await session('20001'),
    b = await session('20002'),
    doctor = await session('10021')
  const path = '/outpatient/actions/',
    list = '/outpatient/window-requests',
    options = '/outpatient/window-request-options?day=' + day
  const post = (
    who: typeof a,
    action: string,
    body: object,
    status: number | number[] = 201,
    key?: string,
  ) => who(path + action, 'POST', body, status, key)
  const policy = async (denied: string[]) =>
    admin('/roles/超级管理员/permissions', 'PUT', {
      denied,
      expectedVersion: (await admin('/me')).policyVersions['超级管理员'],
    })
  const { id: windowId } = await post(admin, 'window', {
    name: '调班测试',
    serviceHours: '全天',
    dept: 'heart',
    active: true,
    staff: ['20001', '20002'],
  })
  const ref = (x: { id: string }, expectedVersion = 1) => ({ id: x.id, expectedVersion })
  const draft = async (login: string, start: string, end: string) => {
    const x = await post(admin, 'shiftDraft', {
      windowId,
      login,
      days: [day],
      start,
      end,
      name: '模拟班次',
      position: 'PRIMARY',
    })
    return ref(x)
  }
  const early = await draft('20001', '10:05', '10:15')
  const first = await draft('20001', '11:00', '12:00')
  const second = await draft('20002', '12:00', '13:00')
  const late = await draft('20001', '13:00', '14:00')
  const leave = await draft('20001', '14:00', '15:00')
  const gap = await draft('20001', '15:00', '16:00')
  const hidden = await draft('20001', '16:00', '17:00')
  await post(admin, 'shiftPublish', { items: [early, first, second, late, leave, gap] })
  const reason = '私人事由'
  const swap = { ...ref(first, 2), kind: 'SWAP', targetId: second.id, targetVersion: 2, reason }
  const change = { ...ref(late, 2), kind: 'CHANGE', day, start: '23:30', end: '01:00', reason }
  const vacation = { ...ref(leave, 2), kind: 'LEAVE', reason }
  const review = (x: { id: string }, version = 1) => ({ ...ref(x, version), agree: true })
  const find = (x: { id: string }) =>
    db.cashWindowSchedule.findUniqueOrThrow({ where: { id: x.id } })
  const state = (x: { id: string }) =>
    db.cashierShiftRequest.findUniqueOrThrow({ where: { id: x.id } })
  const active = () => db.cashWindowSchedule.findMany({ where: { windowId, status: 'PUBLISHED' } })
  const calendar = async (who: typeof a) =>
    (await who('/outpatient/window-calendar?from=' + day + '&to=' + day)).rows
  await t.test('本人范围、同岗候选、草稿隔离及越权拦截', async () => {
    await doctor(list, 'GET', undefined, 403)
    await admin(options, 'GET', undefined, 403)
    await b(options + '&id=' + first.id, 'GET', undefined, 404)
    assert.equal((await a(options)).rows.length, 5)
    const data = await a(options + '&id=' + first.id)
    assert.equal(data.targets.length, 1)
    assert.equal(data.targets[0].id, second.id)
    assert.deepEqual(
      data.people.map((p: { login: string }) => p.login),
      ['20002'],
    )
    await post(b, 'shiftApply', swap, 404)
    await post(a, 'shiftApply', { ...vacation, id: hidden.id, expectedVersion: 1 }, 409)
    await post(a, 'shiftApply', { ...change, start: '12:30', end: '13:30' }, 409)
    await post(a, 'shiftApply', { ...change, start: '13:00', end: '14:00' }, 400)
    await post(a, 'shiftApply', { ...change, start: '10:00', end: '10:10' }, 409)
    await post(a, 'shiftApply', { ...change, reviewerId: '10001' }, 400)
  })
  await t.test('换班需对方确认，拒绝及撤回不改原排班', async () => {
    const key = randomUUID()
    const r = await post(a, 'shiftApply', swap, 201, key)
    assert.deepEqual(await post(a, 'shiftApply', swap, 201, key), r)
    assert.equal(r.status, 'WAITING_PARTNER')
    await post(admin, 'shiftReview', review(r), 409)
    await post(a, 'shiftPartner', review(r), 403)
    await post(b, 'shiftWithdraw', ref(r), 403)
    await post(a, 'shiftApply', swap, 409)
    await post(b, 'shiftApply', { ...vacation, id: second.id }, 409)
    await post(admin, 'shiftCancel', { ...ref(second, 2), reason: '已有申请' }, 409)
    const invitation = await b(list + '?view=partner')
    assert.equal(
      (await calendar(a)).find((x: { id: string }) => x.id === first.id).requestPending,
      true,
    )
    assert.equal(
      (await calendar(b)).find((x: { id: string }) => x.id === second.id).requestPending,
      true,
    )
    assert.equal(invitation.items[0].reason, undefined)
    assert.equal((await a(list)).items[0].reason, reason)
    await post(b, 'shiftPartner', { ...ref(r), agree: false, note: '时间不合适' })
    assert.equal((await state(r)).status, 'REJECTED')
    const again = await post(a, 'shiftApply', swap)
    await post(b, 'shiftPartner', review(again))
    await post(a, 'shiftWithdraw', ref(again), 409)
    await post(a, 'shiftWithdraw', ref(again, 2))
    assert.equal((await state(again)).status, 'CANCELLED')
    assert.equal(
      (await calendar(a)).find((x: { id: string }) => x.id === first.id).requestPending,
      false,
    )
    assert.equal((await find(first)).status, 'PUBLISHED')
  })
  await t.test('审批权限独立，写入失败全量回滚，批准换班只生效一次', async () => {
    const r = await post(a, 'shiftApply', swap)
    await post(b, 'shiftPartner', review(r))
    await post(a, 'shiftReview', review(r, 2), 403)
    await policy(['发布排班'])
    await post(admin, 'shiftReview', review(r, 2), 403)
    await policy(['调班审批'])
    await admin(list, 'GET', undefined, 403)
    await policy([])
    await db.$executeRawUnsafe(
      "CREATE TRIGGER fail_swap BEFORE INSERT ON cash_window_schedules WHEN NEW.status='PUBLISHED' AND NEW.cashierId='" +
        (await find(first)).cashierId +
        "' BEGIN SELECT RAISE(ABORT,'rollback test'); END",
    )
    try {
      await post(admin, 'shiftReview', review(r, 2), 503)
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER fail_swap')
    }
    assert.equal((await state(r)).status, 'PENDING')
    assert.equal((await active()).length, 6)
    assert.equal((await find(second)).status, 'PUBLISHED')
    const key = randomUUID()
    const commit = () => post(admin, 'shiftReview', review(r, 2), 201, key)
    assert.deepEqual(await commit(), await commit())
    await post(admin, 'shiftReview', review(r, 2), 409)
    const rows = await active()
    assert.equal(rows.length, 6)
    const oldA = await find(first),
      oldB = await find(second)
    assert.equal(oldA.status, 'CANCELLED')
    assert.equal(oldB.status, 'CANCELLED')
    assert.equal(rows.find((x) => +x.startAt === +oldA.startAt)?.cashierId, oldB.cashierId)
    assert.equal(rows.find((x) => +x.startAt === +oldB.startAt)?.cashierId, oldA.cashierId)
    assert.equal((await state(r)).status, 'APPROVED')
    assert.equal((await a(options)).rows.length, 5)
  })
  await t.test('调班复核最新冲突，驳回留痕，跨日时间正确', async () => {
    const r = await post(a, 'shiftApply', change)
    assert.equal((await b(list + '?kind=CHANGE')).total, 0)
    const conflict = await draft('20002', '23:45', '00:30')
    await post(admin, 'shiftReview', review(r), 409)
    assert.equal((await find(late)).status, 'PUBLISHED')
    await post(admin, 'shiftReview', { ...ref(r), agree: false }, 400)
    await post(admin, 'shiftReview', { ...ref(r), agree: false, note: '与新增班次冲突' })
    assert.equal((await state(r)).reviewNote, '与新增班次冲突')
    await post(admin, 'shiftCancel', { ...conflict, reason: '测试' })
    const updated = await post(a, 'shiftApply', change)
    await post(admin, 'shiftReview', review(updated))
    const night = (await active()).find((x) => localDay(x.endAt) === tomorrow)!
    assert.equal(+night.endAt - +night.startAt, 90 * 60000)
    assert.equal(night.cashierId, (await find(late)).cashierId)
    assert.equal((await admin(list + '?status=APPROVED&kind=CHANGE')).total, 1)
  })
  await t.test('请假代班需本人确认，无代班人需显式确认空缺', async () => {
    await post(a, 'shiftApply', { ...vacation, login: '20001' }, 409)
    const r = await post(a, 'shiftApply', { ...vacation, login: '20002' })
    await post(admin, 'shiftReview', review(r), 409)
    await post(b, 'shiftPartner', review(r))
    await post(admin, 'shiftReview', review(r, 2))
    const original = await find(leave)
    assert.equal(
      (await active()).find((x) => +x.startAt === +original.startAt)?.cashierId,
      (await find(second)).cashierId,
    )
    const noCover = await post(a, 'shiftApply', { ...vacation, id: gap.id })
    await post(admin, 'shiftReview', review(noCover), 409)
    await post(admin, 'shiftReview', { ...review(noCover), confirmVacancy: true })
    assert.equal((await find(gap)).status, 'CANCELLED')
    assert.equal((await active()).length, 5)
    assert.ok(
      await db.audit.count({
        where: { action: '批准调班申请', target: noCover.id, result: '成功' },
      }),
    )
  })
  await t.test('同班并发申请仅一条，截止时间到达后失效且可按原班签到', async () => {
    const submit = () => post(a, 'shiftApply', { ...vacation, id: early.id }, [201, 409])
    const result = await Promise.all([submit(), submit()])
    assert.deepEqual(result.sort(), [201, 409])
    const r = (await admin(list + '?status=PENDING')).items[0]
    t.mock.timers.tick(5 * 60000)
    await post(admin, 'shiftReview', { ...review(r), confirmVacancy: true }, 409)
    assert.equal((await a(list + '?status=EXPIRED')).total, 1)
    assert.equal((await admin(list + '?status=PENDING')).total, 0)
    await post(admin, 'windowControl', { id: windowId, expectedVersion: 1, scheduleEnabled: true })
    await post(a, 'shiftIn', ref(early, 2))
    assert.equal((await find(early)).duty, 'ON_DUTY')
  })
})
