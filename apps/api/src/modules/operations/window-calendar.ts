import type { CashWindowSchedule, CashierPosition } from '@prisma/client'
import { check, date, fields, flag, found, str, ver, type Context } from './access'
import { uid, type Body } from './outpatient'
import { localDay, midnight } from './database'
import { checkTransition, liveRequest } from './window-schedule'

const dayMs = 86400000
const person = { login: true, name: true }
const windowInfo = {
  id: true,
  name: true,
  code: true,
  location: true,
  serviceHours: true,
  active: true,
  department: { select: { code: true, name: true, active: true } },
}
export async function calendar(c: Context, q: Body) {
  const admin = c.role === 'SUPER_ADMIN',
    director = c.role === 'DEPARTMENT_DIRECTOR',
    self = c.role === 'CASHIER'
  check(
    (admin && c.can('收费窗口排班')) ||
      (director && c.can('本科室窗口排班')) ||
      (self && c.can('我的排班')),
    403,
    '无权查看窗口排班',
  )
  fields(q, 'from', 'to')
  const from = midnight(date(q.from)),
    until = new Date(+midnight(date(q.to)) + dayMs)
  check(until > from && +until - +from <= 42 * dayMs, 400, '查询范围须在 42 天内')
  const where = admin ? {} : { departmentId: c.departmentId }
  const showRequests = (self && c.can('调班申请')) || (admin && c.can('调班审批'))
  const live = liveRequest()
  const rows = await c.tx.cashWindowSchedule.findMany({
    where: {
      ...where,
      ...(self ? { cashierId: c.uid } : {}),
      ...(!admin ? { publishedAt: { not: null }, status: { not: 'DRAFT' as const } } : {}),
      startAt: { lt: until },
      endAt: { gt: from },
    },
    select: {
      id: true,
      version: true,
      windowId: true,
      position: true,
      shiftName: true,
      startAt: true,
      endAt: true,
      status: true,
      remark: admin,
      duty: self || c.can('在岗监管'),
      member: { select: { user: { select: person } } },
      window: self ? { select: windowInfo } : false,
      _count: showRequests
        ? { select: { requests: { where: live }, swaps: { where: live } } }
        : false,
    },
    orderBy: [{ startAt: 'asc' }, { position: 'asc' }, { id: 'asc' }],
  })
  const windows = self
    ? Array.from(new Map(rows.map((s) => [s.windowId, s.window])).values())
    : await c.tx.cashWindow.findMany({
        where,
        select: {
          ...windowInfo,
          staff: admin
            ? {
                where: { role: 'CASHIER', active: true },
                select: person,
                orderBy: { login: 'asc' },
              }
            : false,
        },
        orderBy: { name: 'asc' },
      })
  const templates = admin
    ? await c.tx.cashierShiftTemplate.findMany({
        where: c.can('班次设置') ? {} : { active: true },
        orderBy: { startMinute: 'asc' },
      })
    : []
  return {
    windows,
    templates,
    rows: rows.map(({ member, _count, ...s }) => ({
      ...s,
      window: undefined,
      cashier: member.user,
      requestPending: _count ? !!(_count.requests || _count.swaps) : undefined,
    })),
    today: localDay(),
  }
}

function minute(value: unknown) {
  const time = str(value, 5)
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time), 400, '时间格式应为时和分，如 08:00')
  return +time.slice(0, 2) * 60 + +time.slice(3)
}
export function hours(b: Body) {
  const startMinute = minute(b.start),
    endMinute = minute(b.end)
  check(startMinute !== endMinute, 400, '开始和结束时间不能相同')
  return { startMinute, endMinute }
}
export async function template(c: Context, b: Body) {
  check(c.can('班次设置'), 403, '无权维护班次模板')
  fields(b, 'id', 'name', 'start', 'end', 'active', 'expectedVersion')
  const id = b.id === undefined ? undefined : uid(b.id)
  const data = { name: str(b.name, 30), ...hours(b), active: flag(b.active) }
  const exists = await c.tx.cashierShiftTemplate.findUnique({ where: { name: data.name } })
  check(!exists || exists.id === id, 409, '班次名称已存在')
  if (!id) return c.tx.cashierShiftTemplate.create({ data, select: { id: true } })
  return c.tx.cashierShiftTemplate.update({
    where: { id, version: ver(b.expectedVersion) },
    data: { ...data, version: { increment: 1 } },
    select: { id: true },
  })
}

export function withinServiceHours(service: string, start: Date, end: Date) {
  if (!service || service === '全天') return true
  const [open, close] = service.split('-').map(minute)
  if (open === undefined || close === undefined) return false
  const offset = (+start - +midnight(localDay(start))) / 60000
  const elapsed = (offset - open + 1440) % 1440
  return elapsed + (+end - +start) / 60000 <= (close - open + 1440) % 1440
}
export type Plan = Pick<
  CashWindowSchedule,
  | 'windowId'
  | 'cashierId'
  | 'startAt'
  | 'endAt'
  | 'position'
  | 'shiftName'
  | 'templateId'
  | 'remark'
>
export async function validatePlan(c: Context, plan: Plan, except?: string | string[]) {
  const { windowId, cashierId, startAt, endAt, position } = plan
  const day = localDay(startAt)
  check(
    +startAt > Date.now() && endAt > startAt && +endAt - +startAt < dayMs,
    409,
    day + ' 班次须在未来开始且短于一天',
  )
  const w = found(
    await c.tx.cashWindow.findUnique({
      where: { id: windowId },
      select: {
        ...windowInfo,
        departmentId: true,
        staff: { where: { id: cashierId, active: true, role: 'CASHIER' }, select: { id: true } },
      },
    }),
  )
  check(w.active && w.department.active, 409, '窗口或所属科室已停用')
  check(
    withinServiceHours(w.serviceHours, startAt, endAt),
    409,
    day + ' 排班超出「' + w.name + '」服务时间 ' + w.serviceHours,
  )
  check(w.staff.length, 409, '收费员未获得该窗口授权或已停用')
  const membership = await c.tx.membership.findFirst({
    where: {
      userId: cashierId,
      departmentId: w.departmentId,
      active: true,
      granted: true,
      validFrom: { lte: startAt },
      OR: [{ validUntil: null }, { validUntil: { gte: endAt } }],
    },
  })
  check(membership, 409, day + ' 收费员任职未覆盖整个班次')
  const conflict = await c.tx.cashWindowSchedule.findFirst({
    where: {
      ...(except ? { id: { notIn: Array.isArray(except) ? except : [except] } } : {}),
      status: { not: 'CANCELLED' },
      startAt: { lt: endAt },
      endAt: { gt: startAt },
      OR: [
        { cashierId },
        ...(position === 'PRIMARY' ? [{ windowId, position: 'PRIMARY' as const }] : []),
      ],
    },
    select: { cashierId: true, window: { select: { name: true } } },
  })
  if (conflict && c.role === 'CASHIER') check(false, 409, day + ' 拟调整班次与已有排班冲突')
  if (conflict)
    check(
      false,
      409,
      day +
        ' ' +
        (conflict.cashierId === cashierId
          ? '该收费员已在「' + conflict.window.name + '」排班'
          : '「' + w.name + '」已安排主岗'),
    )
  return w.departmentId
}
async function writeDraft(c: Context, plan: Plan, old?: CashWindowSchedule) {
  const departmentId = await validatePlan(c, plan, old?.id)
  const data = { ...plan, departmentId }
  try {
    if (old)
      return await c.tx.cashWindowSchedule.update({
        where: { id: old.id, version: old.version, status: 'DRAFT' },
        data: { ...data, version: { increment: 1 } },
        select: { id: true },
      })
    return await c.tx.cashWindowSchedule.create({
      data: { ...data, createdBy: c.uid },
      select: { id: true },
    })
  } catch (e) {
    if (
      e instanceof Error &&
      /cashier_no_overlap|window_primary_no_overlap|23P01|收费员或窗口排班冲突/.test(e.message)
    )
      check(false, 409, '排班发生冲突，请刷新后重试')
    throw e
  }
}

async function current(c: Context, b: Body) {
  const row = found(await c.tx.cashWindowSchedule.findUnique({ where: { id: uid(b.id) } }))
  check(row.version === ver(b.expectedVersion), 409, '排班已更新，请刷新后重试')
  return row
}

export async function draft(c: Context, b: Body) {
  fields(
    b,
    'id',
    'expectedVersion',
    'windowId',
    'login',
    'days',
    'templateId',
    'templateVersion',
    'name',
    'start',
    'end',
    'position',
    'remark',
  )
  const old = b.id === undefined ? undefined : await current(c, b)
  check(!old || old.status === 'DRAFT', 409, '仅可修改草稿')
  check(
    Array.isArray(b.days) && b.days.length > 0 && b.days.length <= (old ? 1 : 31),
    400,
    '请选择排班日期，批量排班最多 31 天',
  )
  const days = b.days.map(date)
  check(new Set(days).size === days.length, 400, '排班日期重复')
  const templateId = b.templateId === undefined ? null : uid(b.templateId)
  const source = templateId
    ? found(await c.tx.cashierShiftTemplate.findUnique({ where: { id: templateId } }))
    : null
  if (source)
    check(
      source.active && source.version === ver(b.templateVersion),
      409,
      '班次模板已变更或停用，请重新选择',
    )
  const { startMinute, endMinute } = source ?? hours(b)
  const shiftName = source?.name ?? str(b.name, 30)
  const windowId = uid(b.windowId)
  const cashier = found(
    await c.tx.user.findUnique({ where: { login: str(b.login, 10) }, select: { id: true } }),
  )
  check(b.position === 'PRIMARY' || b.position === 'REVIEW', 400, '请选择主岗或复核岗')
  const position: CashierPosition = b.position
  const remark = str(b.remark ?? '', 160, true)
  const ids: string[] = []
  for (const day of days) {
    const startAt = new Date(+midnight(day) + startMinute * 60000)
    const endAt = new Date(
      +midnight(day) + endMinute * 60000 + (endMinute < startMinute ? dayMs : 0),
    )
    const result = await writeDraft(
      c,
      { windowId, cashierId: cashier.id, templateId, shiftName, startAt, endAt, position, remark },
      old,
    )
    ids.push(result.id)
  }
  return receipt(c, ids, '新增窗口排班草稿')
}

// 批量操作在同一事务逐条留痕，回执仅返回首条记录标识和数量。
async function receipt(c: Context, ids: string[], action: string) {
  if (ids.length > 1)
    await c.tx.audit.createMany({
      data: ids.slice(1).map((target) => ({
        requestId: c.requestId,
        actor: c.login,
        role: c.role,
        dept: c.dept,
        action,
        target,
        result: '成功',
      })),
    })
  return { id: ids[0]!, count: ids.length }
}

async function batch(c: Context, b: Body) {
  fields(b, 'items')
  check(
    Array.isArray(b.items) && b.items.length > 0 && b.items.length <= 100,
    400,
    '请一次选择 1 至 100 条排班',
  )
  const rows: CashWindowSchedule[] = []
  for (const item of b.items) {
    fields(item, 'id', 'expectedVersion')
    rows.push(await current(c, item))
  }
  check(new Set(rows.map((s) => s.id)).size === rows.length, 400, '不可重复选择同一排班')
  return rows
}
export async function publish(c: Context, b: Body) {
  check(c.can('发布排班'), 403, '没有发布排班权限')
  const rows = await batch(c, b)
  for (const s of rows) {
    check(s.status === 'DRAFT', 409, '只能发布草稿')
    checkTransition(s.status, 'PUBLISHED', s.duty)
    await validatePlan(c, s, s.id)
    await c.tx.cashWindowSchedule.update({
      where: { id: s.id, version: s.version, status: 'DRAFT' },
      data: { status: 'PUBLISHED', publishedAt: new Date(), version: { increment: 1 } },
    })
  }
  return receipt(
    c,
    rows.map((s) => s.id),
    '发布窗口排班',
  )
}

export async function copyWeek(c: Context, b: Body) {
  const rows = await batch(c, b)
  const ids: string[] = []
  for (const s of rows) {
    check(!['CANCELLED', 'EXCEPTION'].includes(s.status), 409, '不可复制已取消或异常的排班')
    const result = await writeDraft(c, {
      windowId: s.windowId,
      cashierId: s.cashierId,
      shiftName: s.shiftName,
      position: s.position,
      remark: '',
      templateId: null,
      startAt: new Date(+s.startAt + 7 * dayMs),
      endAt: new Date(+s.endAt + 7 * dayMs),
    })
    ids.push(result.id)
  }
  return receipt(c, ids, '复制窗口排班')
}
export async function checkPlanDependencies(c: Context, id: string, exceptRequest?: string) {
  check(
    !(await c.tx.cashierShiftRequest.count({
      where: {
        OR: [{ scheduleId: id }, { targetId: id }],
        ...liveRequest(),
        ...(exceptRequest ? { id: { not: exceptRequest } } : {}),
      },
    })),
    409,
    '请先处理调班申请',
  )
  check(
    !(await c.tx.cashierHandover.count({
      where: { OR: [{ fromScheduleId: id }, { toScheduleId: id }], status: { not: 'CLOSED' } },
    })),
    409,
    '排班已关联交接班，无法取消',
  )
}
export async function cancelPlan(c: Context, b: Body) {
  fields(b, 'id', 'expectedVersion', 'reason')
  const s = await current(c, b)
  check(s.status === 'DRAFT' || s.status === 'PUBLISHED', 409, '仅可取消草稿或尚未签到的已发布班次')
  check(s.status === 'DRAFT' || c.can('发布排班'), 403, '无权取消已发布的班次')
  checkTransition(s.status, 'CANCELLED', s.duty)
  const reason = str(b.reason, 120)
  await checkPlanDependencies(c, s.id)
  return c.tx.cashWindowSchedule.update({
    where: { id: s.id, version: s.version, status: s.status },
    data: {
      status: 'CANCELLED',
      remark: [s.remark, '取消原因 · ' + reason].filter(Boolean).join('\n'),
      version: { increment: 1 },
    },
    select: { id: true },
  })
}
