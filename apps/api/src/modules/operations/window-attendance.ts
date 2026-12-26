import { randomUUID } from 'node:crypto'
import type {
  CashWindowSchedule,
  CashierAttendanceEvent,
  Prisma,
  CashierDuty,
  WindowShiftStatus,
} from '@prisma/client'
import { check, date, fields, found, str, ver, type Context } from './access'
import { localDay, midnight } from './database'
import { uid, type Body } from './outpatient'
import { awaitingPrior, checkTransition, successors, waitingForHandover } from './window-schedule'
import { checkPlanDependencies } from './window-calendar'
import { clearClaim } from './window-billing'

type Event = Exclude<CashierAttendanceEvent, 'BEGIN_HANDOVER'>
type Shift = Pick<CashWindowSchedule, 'startAt' | 'endAt' | 'status' | 'duty'>
const windowSelect = {
  name: true,
  code: true,
  location: true,
  active: true,
  scheduleEnabled: true,
  department: { select: { name: true, active: true } },
}
function state(s: Shift, now: Date, enabled: boolean) {
  if (s.duty === 'ABSENT') return '缺勤'
  if (s.status === 'COMPLETED') return '已签退'
  if (s.status === 'EXCEPTION') return '异常'
  if (!enabled) return '未启用排班控制'
  if (s.status === 'PUBLISHED')
    return now < s.startAt ? '未到班' : now >= s.endAt ? '已过未签到' : '待签到'
  if (s.duty === 'HANDOVER') return '交班中'
  if (now >= s.endAt) return '超时未签退'
  return s.duty === 'AWAY' ? '暂离' : '在岗'
}
function actions(s: Shift, now: Date, admin: boolean, enabled: boolean): Event[] {
  if (!enabled) return []
  if (admin) return s.status === 'PUBLISHED' && now >= s.endAt ? ['ABSENCE'] : []
  if (s.status === 'PUBLISHED' && s.duty === 'WAITING' && now >= s.startAt && now < s.endAt)
    return ['SIGN_IN']
  if (s.status === 'IN_PROGRESS' && s.duty === 'HANDOVER') return ['SIGN_OUT']
  if (s.status !== 'IN_PROGRESS' || !['ON_DUTY', 'AWAY'].includes(s.duty)) return []
  if (now >= s.endAt) return ['SIGN_OUT']
  return s.duty === 'AWAY' ? ['RESUME'] : ['LEAVE', 'SIGN_OUT']
}

export function liveClaims(now: Date): Prisma.BillWhereInput {
  return {
    status: '待缴费',
    claimedAt: { gt: new Date(+now - 900000) },
    OR: [{ registrationId: null }, { registration: { expiresAt: { gt: now } } }],
  }
}

export async function attendance(c: Context, q: Body) {
  const admin = c.role === 'SUPER_ADMIN'
  check(
    admin ? c.can('在岗监管') : c.role === 'CASHIER' && c.can('上下班签到'),
    403,
    '无权查看窗口考勤',
  )
  fields(q, 'day')
  const now = new Date(),
    today = localDay(now),
    day = q.day === undefined ? today : date(q.day)
  const start = midnight(day),
    end = new Date(+start + 86400000)
  const rows = await c.tx.cashWindowSchedule.findMany({
    where: {
      ...(admin ? {} : { cashierId: c.uid, departmentId: c.departmentId }),
      publishedAt: { not: null },
      AND: [
        {
          OR: [
            { status: { in: ['PUBLISHED', 'IN_PROGRESS', 'EXCEPTION', 'COMPLETED'] } },
            { duty: 'ABSENT' },
          ],
        },
        {
          OR: [
            { startAt: { lt: end }, endAt: { gt: start } },
            ...(today === day ? [{ status: 'IN_PROGRESS' as const }] : []),
          ],
        },
      ],
    },
    select: {
      id: true,
      version: true,
      windowId: true,
      window: { select: windowSelect },
      position: true,
      shiftName: true,
      startAt: true,
      endAt: true,
      status: true,
      duty: true,
      member: { select: { user: { select: { id: true, name: true, login: true } } } },
      attendance: {
        select: { event: true, reason: true, time: true },
        orderBy: [
          { scheduleVersion: { sort: 'asc', nulls: 'first' } },
          { time: 'asc' },
          { id: 'asc' },
        ],
      },
      incoming: { select: { status: true } },
      outgoing: { select: { status: true } },
      _count: { select: { claims: { where: liveClaims(now) }, payments: true } },
    },
    orderBy: [{ startAt: 'asc' }, { position: 'asc' }, { id: 'asc' }],
  })
  // 含跨班次等待交班的情况，监管页和收费员端使用同一判断。
  const waiting = await waitingForHandover(
    c.tx,
    rows
      .filter((s) => s.status === 'IN_PROGRESS' && !s.incoming)
      .map((s) => ({ ...s, cashierId: s.member.user.id })),
  )
  const active = !admin && rows.find((s) => s.status === 'IN_PROGRESS')
  const hasNext =
    active &&
    !active.outgoing &&
    !!(await successors(c.tx, { ...active, cashierId: c.uid, departmentId: c.departmentId })).length
  return {
    now,
    today,
    day,
    rows: rows.map(({ member, attendance, _count, incoming, outgoing, ...s }) => {
      const pending = [incoming, outgoing].find(
        (h) => h && ['EXCEPTION', 'PENDING'].includes(h.status),
      )
      const settled = s.duty === 'HANDOVER' && !pending
      const prior = waiting.has(s.id)
      const needsClosing =
        s.status === 'IN_PROGRESS' &&
        !outgoing &&
        (_count.payments > 0 || (active && active.id === s.id && hasNext))
      const enabled = s.window.scheduleEnabled && s.window.active && s.window.department.active
      const signIn = attendance.find((e) => e.event === 'SIGN_IN')?.time
      const signOut = attendance.find((e) => e.event === 'SIGN_OUT')?.time
      const minutes = (ms: number) => Math.max(0, Math.floor(ms / 60000))
      return {
        ...s,
        cashier: { name: member.user.name, login: member.user.login },
        events: attendance,
        claims: _count.claims,
        signIn,
        signOut,
        lateMinutes: signIn ? minutes(+signIn - +s.startAt) : 0,
        earlyMinutes: signOut ? minutes(+s.endAt - +signOut) : 0,
        needsClosing,
        label: prior
          ? '等待交班'
          : settled
            ? '已班结'
            : pending && s.status === 'IN_PROGRESS'
              ? pending.status === 'EXCEPTION'
                ? '交接异常'
                : incoming === pending
                  ? '待接班'
                  : '交班中'
              : state(s, now, enabled),
        actions:
          admin && !c.can('发布排班')
            ? []
            : actions(s, now, admin, enabled).filter(
                (a) => !(a === 'SIGN_OUT' && (prior || pending || needsClosing)),
              ),
      }
    }),
  }
}

export async function lockedVersion(c: Context, b: Body, admin = false) {
  const s = found(
    await c.tx.cashWindowSchedule.findFirst({
      where: {
        id: uid(b.id),
        publishedAt: { not: null },
        ...(admin
          ? {}
          : {
              cashierId: c.uid,
              departmentId: c.departmentId,
              window: {
                departmentId: c.departmentId,
                staff: { some: { id: c.uid, role: 'CASHIER', active: true } },
              },
            }),
      },
      include: { window: { select: windowSelect } },
    }),
  )
  check(s.version === ver(b.expectedVersion), 409, '班次状态已变更，请刷新后重试')
  check(
    s.window.active && s.window.department.active && s.window.scheduleEnabled,
    409,
    '请先启用窗口及排班控制',
  )
  return s
}

const target: Record<Event, [WindowShiftStatus, CashierDuty]> = {
  SIGN_IN: ['IN_PROGRESS', 'ON_DUTY'],
  LEAVE: ['IN_PROGRESS', 'AWAY'],
  RESUME: ['IN_PROGRESS', 'ON_DUTY'],
  SIGN_OUT: ['COMPLETED', 'SIGNED_OUT'],
  ABSENCE: ['CANCELLED', 'ABSENT'],
}
export function punch(event: Event) {
  return async (c: Context, b: Body) => {
    const admin = event === 'ABSENCE'
    check(
      admin
        ? c.role === 'SUPER_ADMIN' && c.can('在岗监管') && c.can('发布排班')
        : c.role === 'CASHIER' && c.can('上下班签到'),
      403,
      '无权操作此班次',
    )
    fields(b, 'id', 'expectedVersion', 'reason')
    const s = await lockedVersion(c, b, admin)
    const now = new Date()
    check(
      actions(s, now, admin, true).includes(event),
      409,
      event === 'SIGN_IN'
        ? '仅可在已发布班次的起止时间内签到一次'
        : '当前时段或在岗状态不允许此操作，请刷新后重试',
    )
    const reason = str(b.reason ?? '', 120, true)
    if (event === 'LEAVE' || admin || (event === 'SIGN_OUT' && now < s.endAt))
      check(reason, 400, '请填写暂离、缺勤或提前签退的原因')
    const { tx } = c
    if (event === 'SIGN_IN') {
      const other = await tx.cashWindowSchedule.findFirst({
        where: {
          cashierId: c.uid,
          status: { in: ['IN_PROGRESS', 'EXCEPTION'] },
          duty: { in: ['ON_DUTY', 'AWAY', 'HANDOVER'] },
        },
        select: { window: { select: { name: true, department: { select: { name: true } } } } },
      })
      check(
        !other,
        409,
        '请先处理「' +
          other?.window.department.name +
          ' · ' +
          other?.window.name +
          '」未签退的班次',
      )
    }
    if (event === 'LEAVE' || event === 'SIGN_OUT') {
      check(
        !(await tx.bill.count({ where: { ...liveClaims(now), claimScheduleId: s.id } })),
        409,
        '请先完成收款或在「上下班签到」释放本班已认领订单',
      )
    }
    if (event === 'SIGN_OUT') {
      if (s.duty !== 'HANDOVER') {
        check(
          (await tx.cashierHandover.count({ where: { toScheduleId: s.id } })) ||
            !(await awaitingPrior(tx, s)),
          409,
          '请等待上一班完成班结',
        )
        check(
          !(await tx.payment.count({ where: { scheduleId: s.id } })) &&
            !(await successors(tx, s)).length,
          409,
          '本班有流水或接班人员，请先完成班结与交接',
        )
      }
      check(
        !(await tx.cashierHandover.count({
          where: {
            OR: [{ fromScheduleId: s.id }, { toScheduleId: s.id }],
            status: { in: ['PENDING', 'EXCEPTION'] },
          },
        })),
        409,
        '请先处理未完成的交接班',
      )
    }
    const [status, duty] = target[event]
    let previous = s.status
    if (admin) {
      await checkPlanDependencies(c, s.id)
      checkTransition(previous, 'EXCEPTION', 'ABSENT')
      await tx.cashWindowSchedule.update({
        where: { id: s.id, status: previous, version: s.version },
        data: { status: 'EXCEPTION', duty: 'ABSENT' },
      })
      previous = 'EXCEPTION'
    }
    if (previous !== status) checkTransition(previous, status, duty)
    const updated = await tx.cashWindowSchedule.update({
      where: { id: s.id, status: previous, version: s.version, duty: admin ? 'ABSENT' : s.duty },
      data: { status, duty, version: { increment: 1 } },
      select: { id: true, version: true },
    })
    await tx.cashierAttendance.create({
      data: {
        scheduleId: s.id,
        scheduleVersion: updated.version,
        event,
        reason,
        time: now,
        requestId: c.requestId ?? randomUUID(),
      },
    })
    return updated
  }
}

// 班次已经结束时仍可释放本班订单，不开放新的认领或收款权限。
export async function releaseShiftClaims(c: Context, b: Body) {
  check(c.role === 'CASHIER' && c.can('上下班签到') && c.can('门诊收费'), 403, '没有释放订单权限')
  fields(b, 'id', 'expectedVersion', 'count')
  const s = await lockedVersion(c, b)
  check(s.status === 'IN_PROGRESS', 409, '班次已结束')
  const { count } = await c.tx.bill.updateMany({
    where: {
      ...liveClaims(new Date()),
      claimScheduleId: s.id,
      claimedWindow: s.windowId,
      claimedBy: c.login,
    },
    data: clearClaim,
  })
  check(count === ver(b.count), 409, '待收订单数量已变化，请刷新后确认')
  return { id: s.id, count }
}
