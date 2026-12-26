import type { CashierDuty, CashWindowSchedule, WindowShiftStatus, Prisma } from '@prisma/client'
import { check, fields, flag, found, ver, type Context, type Tx } from './access'
import { uid, type Body } from './outpatient'

// 任一相关班次或拟调入时段开始，申请即失效，不再占用排班。
export function liveRequest(now = new Date()): Prisma.CashierShiftRequestWhereInput {
  return {
    status: { in: ['WAITING_PARTNER', 'PENDING'] },
    schedule: { startAt: { gt: now } },
    AND: [
      { OR: [{ targetId: null }, { target: { startAt: { gt: now } } }] },
      { OR: [{ requestedStart: null }, { requestedStart: { gt: now } }] },
    ],
  }
}

// 统一约束排班生命周期。异常班次需先由管理人员处理，不能直接恢复收款。
const transitions: Record<WindowShiftStatus, WindowShiftStatus[]> = {
  DRAFT: ['PUBLISHED', 'CANCELLED'],
  PUBLISHED: ['IN_PROGRESS', 'CANCELLED', 'EXCEPTION'],
  IN_PROGRESS: ['COMPLETED', 'EXCEPTION'],
  EXCEPTION: ['PUBLISHED', 'IN_PROGRESS', 'CANCELLED', 'COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
}
const duties: Record<WindowShiftStatus, CashierDuty[]> = {
  DRAFT: ['WAITING'],
  PUBLISHED: ['WAITING'],
  IN_PROGRESS: ['ON_DUTY', 'AWAY', 'HANDOVER'],
  COMPLETED: ['SIGNED_OUT'],
  CANCELLED: ['WAITING', 'ABSENT'],
  EXCEPTION: ['WAITING', 'ABSENT', 'ON_DUTY', 'AWAY', 'HANDOVER'],
}

export function checkTransition(from: WindowShiftStatus, to: WindowShiftStatus, duty: CashierDuty) {
  check(transitions[from].includes(to) && duties[to].includes(duty), 409, '排班状态变更无效')
}

export async function setWindowControl(c: Context, b: Body) {
  check(c.role === 'SUPER_ADMIN' && c.can('收费窗口'), 403, '需要收费窗口管理权限')
  fields(b, 'id', 'scheduleEnabled', 'expectedVersion')
  const id = uid(b.id)
  const scheduleEnabled = flag(b.scheduleEnabled)
  const version = ver(b.expectedVersion)
  const w = found(await c.tx.cashWindow.findUnique({ where: { id } }))
  check(w.version === version, 409, '窗口已变更，请刷新后重试')
  if (w.scheduleEnabled === scheduleEnabled) return { id }
  check(!scheduleEnabled || w.active, 409, '请先启用收费窗口')
  check(
    !(await c.tx.cashWindowSchedule.count({
      where: { windowId: id, status: { in: ['IN_PROGRESS', 'EXCEPTION'] } },
    })),
    409,
    '请先处理在岗或异常班次',
  )
  check(
    !(await c.tx.bill.count({
      where: {
        claimedWindow: id,
        status: '待缴费',
        claimedAt: { gt: new Date(Date.now() - 900000) },
      },
    })) && !(await c.tx.refund.count({ where: { windowId: id, status: '待审核' } })),
    409,
    '请先释放待收订单或处理待审核退费',
  )
  await c.tx.cashWindow.update({
    where: { id, version },
    data: { scheduleEnabled, version: { increment: 1 } },
  })
  return { id }
}

// 只交给时间相接的同窗口同岗人员。复核岗可能多人并行，须明确选择。
export function successors(
  tx: Tx,
  s: Pick<CashWindowSchedule, 'windowId' | 'position' | 'endAt' | 'cashierId' | 'departmentId'>,
) {
  return tx.cashWindowSchedule.findMany({
    where: {
      windowId: s.windowId,
      departmentId: s.departmentId,
      position: s.position,
      startAt: s.endAt,
      cashierId: { not: s.cashierId },
      publishedAt: { not: null },
      status: { in: ['PUBLISHED', 'IN_PROGRESS'] },
      incoming: null,
      closing: null,
    },
    select: {
      id: true,
      shiftName: true,
      startAt: true,
      endAt: true,
      version: true,
      member: { select: { user: { select: { login: true, name: true } } } },
    },
    orderBy: { id: 'asc' },
  })
}

// 后班可能先签到。上一班尚未生成交接单时也不能跳过交接直接收款。
type ShiftStart = Pick<CashWindowSchedule, 'id' | 'windowId' | 'cashierId' | 'position' | 'startAt'>
export async function waitingForHandover(tx: Tx, starts: ShiftStart[]) {
  const result = new Set<string>()
  if (!starts.length) return result
  const previous = await tx.cashWindowSchedule.findMany({
    where: {
      windowId: { in: [...new Set(starts.map((s) => s.windowId))] },
      endAt: { in: starts.map((s) => s.startAt) },
      status: 'IN_PROGRESS',
      outgoing: null,
    },
    select: { windowId: true, endAt: true, cashierId: true, position: true },
  })
  for (const s of starts) {
    if (
      previous.some(
        (p) =>
          p.windowId === s.windowId &&
          p.position === s.position &&
          +p.endAt === +s.startAt &&
          p.cashierId !== s.cashierId,
      )
    )
      result.add(s.id)
  }
  return result
}

export async function awaitingPrior(tx: Tx, s: ShiftStart) {
  return (await waitingForHandover(tx, [s])).has(s.id)
}

// 每次在当前业务事务内核对，不使用客户端提供的班次或岗位。
async function currentShift(c: Context, windowId: string) {
  const now = new Date()
  const current = await c.tx.cashWindowSchedule.findFirst({
    where: {
      cashierId: c.uid,
      departmentId: c.departmentId,
      windowId,
      publishedAt: { not: null },
      status: { in: ['PUBLISHED', 'IN_PROGRESS'] },
      startAt: { lte: now },
      endAt: { gt: now },
    },
    select: {
      id: true,
      position: true,
      status: true,
      duty: true,
      windowId: true,
      cashierId: true,
      startAt: true,
      incoming: { select: { status: true } },
      closing: { select: { id: true } },
    },
  })
  const waiting =
    current?.status === 'IN_PROGRESS' && !current.incoming && (await awaitingPrior(c.tx, current))
  return (
    current && {
      ...current,
      waiting,
      blocked:
        waiting ||
        !!current.closing ||
        ['PENDING', 'EXCEPTION'].includes(current.incoming?.status ?? ''),
    }
  )
}

export async function activeDuty(c: Context, windowId: string) {
  if (c.role !== 'CASHIER' || !c.can('上下班签到')) return null
  const s = await currentShift(c, windowId)
  return s?.status === 'IN_PROGRESS' && s.duty === 'ON_DUTY' && !s.blocked ? s : null
}

export async function requireDuty(c: Context, windowId: string, action: string) {
  check(c.role === 'CASHIER' && c.can('上下班签到'), 403, '请联系管理员核对签到权限')
  const current = await currentShift(c, windowId)
  check(current, 403, '当前窗口暂无有效排班，请联系超级管理员')
  check(
    !current.blocked,
    403,
    current.closing
      ? '本班已班结，不可继续办理业务'
      : current.waiting
        ? '请等待上一班完成班结并提交交班'
        : '请先在「交接班管理」完成接班或处理异常',
  )
  check(
    current.status === 'IN_PROGRESS' && current.duty === 'ON_DUTY',
    403,
    current.duty === 'AWAY'
      ? '请先返回岗位'
      : current.duty === 'HANDOVER'
        ? '交班期间暂停办理窗口业务'
        : '请先完成上班签到并确认在岗',
  )
  check(
    // 打印只针对本人在本窗口经办的流水，包括复核岗办理的退款。
    action === 'print' || current.position === (action === 'review' ? 'REVIEW' : 'PRIMARY'),
    403,
    action === 'review' ? '退费确认需由在岗复核员办理' : '当前为复核岗，请由本窗口在岗主岗办理',
  )
  return current.id
}
