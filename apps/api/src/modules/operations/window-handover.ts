import { randomUUID } from 'node:crypto'
import type { CashWindowSchedule, Prisma } from '@prisma/client'
import { check, date, digest, fields, found, str, ver, type Context } from './access'
import { localDay, midnight } from './database'
import { uid, type Body } from './outpatient'
import { liveClaims, lockedVersion } from './window-attendance'
import { awaitingPrior, successors } from './window-schedule'

const person = { select: { name: true, login: true } }
const shift = {
  select: {
    id: true,
    windowId: true,
    cashierId: true,
    departmentId: true,
    shiftName: true,
    position: true,
    startAt: true,
    endAt: true,
    status: true,
    duty: true,
    version: true,
    member: { select: { user: person } },
    window: { select: { name: true, code: true, department: { select: { name: true } } } },
  },
} as const
const amounts = {
  id: true,
  received: true,
  refunded: true,
  net: true,
  expectedCash: true,
  actualCash: true,
  difference: true,
  createdAt: true,
}
const open = ['PENDING', 'EXCEPTION'] as const
function period(q: Body) {
  fields(q, 'day')
  const today = localDay()
  const day = q.day === undefined ? today : date(q.day)
  const start = midnight(day)
  return { today, day, start, end: new Date(+start + 86400000) }
}

export async function closings(c: Context, q: Body) {
  check(c.role === 'CASHIER', 403)
  const { day, today, start, end } = period(q)
  const rows = await c.tx.cashWindowSchedule.findMany({
    where: {
      cashierId: c.uid,
      departmentId: c.departmentId,
      status: { in: ['IN_PROGRESS', 'COMPLETED'] },
      OR: [
        { startAt: { lt: end }, endAt: { gt: start } },
        ...(day === today ? [{ status: 'IN_PROGRESS' as const }] : []),
      ],
    },
    select: {
      ...shift.select,
      closing: { select: amounts },
      incoming: { select: { status: true } },
      outgoing: { select: { status: true } },
    },
    orderBy: { startAt: 'desc' },
  })
  return { day, today, rows }
}

// 预览和提交使用同一套口径。班次跨日时保留每笔业务的营业日，不合并日结。
async function calculate(c: Context, s: CashWindowSchedule) {
  const tx = c.tx
  check(
    s.status === 'IN_PROGRESS' &&
      (s.duty === 'ON_DUTY' || (s.duty === 'AWAY' && s.endAt <= new Date())),
    409,
    '仅在岗或到期未签退的班次可班结',
  )
  const incoming = await tx.cashierHandover.findUnique({
    where: { toScheduleId: s.id },
    select: { status: true },
  })
  check(
    incoming ? ['CONFIRMED', 'CLOSED'].includes(incoming.status) : !(await awaitingPrior(tx, s)),
    409,
    '请先完成上一班的交接',
  )
  const events = await tx.payment.findMany({
    where: { scheduleId: s.id },
    select: {
      id: true,
      day: true,
      channel: true,
      amount: true,
      kind: true,
      ticket: true,
      actor: true,
      windowId: true,
    },
    orderBy: { id: 'asc' },
  })
  const candidates = await successors(tx, s)
  const claims = await tx.bill.count({
    where: { ...liveClaims(new Date()), claimScheduleId: s.id },
  })
  const refunds = await tx.refund.findMany({
    where: { requestScheduleId: s.id, status: '待审核' },
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  let received = 0,
    refunded = 0,
    expectedCash = 0
  for (const p of events) {
    check(
      p.actor === c.login && p.windowId === s.windowId && ['收费', '退款'].includes(p.kind),
      409,
      '存在归属异常的流水，请联系管理员',
    )
    if (p.kind === '收费') received += p.amount
    else refunded += p.amount
    if (p.channel === '现金') expectedCash += p.kind === '收费' ? p.amount : -p.amount
  }
  check(received <= 2147483647 && refunded <= 2147483647, 409, '本班金额超过系统上限，请联系管理员')
  const stamp = digest(
    JSON.stringify([s.id, s.version, events, refunds, candidates.map((x) => x.id)]),
  )
  return {
    received,
    refunded,
    net: received - refunded,
    expectedCash,
    stamp,
    candidates,
    claims,
    snapshot: {
      pendingRefunds: refunds.length,
      events: events.map(({ ticket, day, channel, kind, amount }) => ({
        ticket,
        day,
        channel,
        kind,
        amount,
      })),
    },
  }
}

export async function preview(c: Context, q: Body) {
  check(c.role === 'CASHIER', 403)
  fields(q, 'id', 'version')
  const id = uid(q.id)
  const previous = await c.tx.cashierShiftClosing.findFirst({
    where: { scheduleId: id, schedule: { cashierId: c.uid, departmentId: c.departmentId } },
    select: { ...amounts, snapshot: true },
  })
  if (previous) return previous
  const s = await lockedVersion(c, { id, expectedVersion: Number(q.version) })
  return calculate(c, s)
}

export async function settle(c: Context, b: Body) {
  check(c.role === 'CASHIER' && c.can('上下班签到'), 403, '请核对上下班签到权限')
  fields(b, 'id', 'expectedVersion', 'stamp', 'cash', 'toId', 'notes', 'reason')
  const s = await lockedVersion(c, b)
  const { stamp, candidates, claims, snapshot, ...summary } = await calculate(c, s)
  check(stamp === b.stamp, 409, '流水、退费或接班人员已变更，请重新预览')
  check(!claims, 409, '请先完成收款或释放本班已认领的订单')
  const actualCash = b.cash
  check(
    typeof actualCash === 'number' &&
      Number.isSafeInteger(actualCash) &&
      Math.abs(actualCash) <= 2147483647,
    400,
    '请核对实点现金净额',
  )
  const difference = actualCash - summary.expectedCash
  check(Math.abs(difference) <= 2147483647, 400, '现金差额超出范围')
  const toScheduleId = b.toId ? uid(b.toId) : null
  check(
    candidates.length ? candidates.some((x) => x.id === toScheduleId) : !toScheduleId,
    409,
    '请选择同窗口同岗位的相邻接班人员',
  )
  check(!toScheduleId || c.can('交接班管理'), 403, '缺少交接班管理权限')
  const notes = str(b.notes ?? '', 300, true)
  const reason = str(b.reason ?? '', 200, true)
  check(!snapshot.pendingRefunds || notes, 400, '有待审核退费，请填写交接说明')
  check(!difference || reason, 400, '现金存在差异，请填写原因')
  const status = difference ? 'EXCEPTION' : toScheduleId ? 'PENDING' : 'CLOSED'
  const now = new Date()
  const tx = c.tx
  // 先锁定交班状态，再原子写入不可修改的班结单、交接记录及考勤。
  const changed = await tx.cashWindowSchedule.update({
    where: { id: s.id, version: s.version, status: 'IN_PROGRESS', duty: s.duty },
    data: { duty: 'HANDOVER', version: { increment: 1 } },
  })
  await tx.cashierShiftClosing.create({
    data: { scheduleId: s.id, ...summary, actualCash, difference, snapshot, createdAt: now },
  })
  await tx.cashierAttendance.create({
    data: {
      scheduleId: s.id,
      scheduleVersion: changed.version,
      event: 'BEGIN_HANDOVER',
      time: now,
      requestId: c.requestId ?? randomUUID(),
      reason: toScheduleId ? '班结并交班' : '独立班结',
    },
  })
  return tx.cashierHandover.create({
    data: {
      fromScheduleId: s.id,
      toScheduleId,
      status,
      notes,
      exceptionReason: difference ? '现金差异 · ' + reason : null,
      createdAt: now,
      confirmedAt: status === 'CLOSED' ? now : null,
    },
    select: { id: true, status: true, version: true },
  })
}

export async function handovers(c: Context, q: Body) {
  const admin = c.role === 'SUPER_ADMIN'
  check(
    admin ? c.can('交接班记录') : c.role === 'CASHIER' && c.can('交接班管理'),
    403,
    '没有交接班查询权限',
  )
  const { day, today, start, end } = period(q)
  const own = { cashierId: c.uid, departmentId: c.departmentId }
  const where: Prisma.CashierHandoverWhereInput = {
    AND: [
      admin ? {} : { OR: [{ fromSchedule: own }, { toSchedule: own }] },
      {
        OR: [
          { createdAt: { gte: start, lt: end } },
          ...(day === today ? [{ status: { in: [...open] } }] : []),
        ],
      },
    ],
  }
  const list = await c.tx.cashierHandover.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      status: true,
      notes: true,
      exceptionReason: true,
      version: true,
      createdAt: true,
      confirmedAt: true,
      reviewer: person,
      fromSchedule: { select: { ...shift.select, closing: { select: amounts } } },
      toSchedule: shift,
    },
  })
  const now = new Date()
  return {
    day,
    today,
    rows: list.map(({ fromSchedule: from, toSchedule: to, ...h }) => ({
      ...h,
      from,
      to,
      receiving: to?.cashierId === c.uid,
      canAccept:
        h.status === 'PENDING' &&
        to?.cashierId === c.uid &&
        to.status === 'IN_PROGRESS' &&
        to.duty === 'ON_DUTY' &&
        to.startAt <= now &&
        to.endAt > now &&
        c.can('上下班签到'),
      canReport: h.status === 'PENDING' && !admin,
      canResolve:
        admin &&
        c.can('异常交班审批') &&
        (h.status === 'EXCEPTION' || (h.status === 'PENDING' && !!to && to.endAt <= now)),
    })),
  }
}

export function processHandover(action: 'accept' | 'report' | 'resolve') {
  return async (c: Context, b: Body) => {
    fields(b, 'id', 'expectedVersion', ...(action === 'accept' ? [] : ['reason']))
    const admin = action === 'resolve'
    check(
      admin
        ? c.role === 'SUPER_ADMIN' && c.can('交接班记录') && c.can('异常交班审批')
        : c.role === 'CASHIER' && c.can('交接班管理'),
      403,
    )
    const id = uid(b.id)
    const own = { cashierId: c.uid, departmentId: c.departmentId }
    const h = found(
      await c.tx.cashierHandover.findFirst({
        where: { id, ...(admin ? {} : { OR: [{ fromSchedule: own }, { toSchedule: own }] }) },
        include: { fromSchedule: shift, toSchedule: shift },
      }),
    )
    check(h.version === ver(b.expectedVersion), 409, '交接状态已变化，请刷新')
    const now = new Date()
    const to = h.toSchedule
    const from = h.fromSchedule
    check(from.status === 'IN_PROGRESS' && from.duty === 'HANDOVER', 409, '交班人状态已变化')
    const reason = action === 'accept' ? '' : str(b.reason, 200)
    const data: Prisma.CashierHandoverUncheckedUpdateInput = { version: { increment: 1 } }
    if (admin) {
      check(
        h.status === 'EXCEPTION' || (h.status === 'PENDING' && to && to.endAt <= now),
        409,
        '仅可处理异常或接班超时记录',
      )
      data.status = 'CLOSED'
      data.reviewedBy = c.uid
      data.exceptionReason = (h.exceptionReason ?? '接班超时') + '\n处理意见 · ' + reason
      data.confirmedAt = now
    } else {
      check(h.status === 'PENDING', 409, '本次交接已经处理')
      if (action === 'accept') {
        check(
          c.can('上下班签到') &&
            to &&
            to.cashierId === c.uid &&
            to.departmentId === c.departmentId &&
            from.cashierId !== c.uid,
          403,
          '仅指定接班人可确认',
        )
        const target = await lockedVersion(c, { id: to.id, expectedVersion: to.version })
        check(
          target.windowId === from.windowId &&
            target.position === from.position &&
            +target.startAt === +from.endAt &&
            target.status === 'IN_PROGRESS' &&
            target.duty === 'ON_DUTY' &&
            target.startAt <= now &&
            now < target.endAt,
          409,
          '请在接班时段内签到或返岗后再确认',
        )
        data.status = 'CONFIRMED'
        data.confirmedAt = now
      } else {
        data.status = 'EXCEPTION'
        data.exceptionReason = (from.cashierId === c.uid ? '交班人' : '接班人') + '反馈 · ' + reason
      }
    }
    return c.tx.cashierHandover.update({
      where: { id, version: h.version, status: h.status },
      data,
      select: { id: true, status: true, version: true },
    })
  }
}
