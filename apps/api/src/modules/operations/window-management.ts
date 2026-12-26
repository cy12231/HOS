import { randomUUID } from 'node:crypto'
import { check, date, fields, flag, found, str, valid, ver, type Context, type Tx } from './access'
import { withinServiceHours } from './window-calendar'
import { liveRequest } from './window-schedule'
import { localDay, midnight } from './database'
import { uid, type Body } from './outpatient'

const serviceTypes = [
  '普通收费窗口',
  '综合服务窗口',
  '挂号窗口',
  '退费窗口',
  '急诊收费窗口',
  '住院收费窗口',
  '自助服务窗口',
]
const person = { login: true, name: true }
const shiftFields = {
  id: true,
  startAt: true,
  endAt: true,
  shiftName: true,
  position: true,
  status: true,
  duty: true,
  member: { select: { user: { select: person } } },
} as const
export async function windows(c: Context) {
  const now = new Date()
  const list = await c.tx.cashWindow.findMany({
    include: {
      department: { select: { code: true } },
      staff: { select: person, orderBy: { login: 'asc' } },
      schedules: c.can('在岗监管')
        ? {
            where: {
              startAt: { lte: now },
              endAt: { gt: now },
              status: { in: ['PUBLISHED', 'IN_PROGRESS', 'EXCEPTION'] },
            },
            select: shiftFields,
            orderBy: { position: 'asc' },
          }
        : false,
    },
    orderBy: { name: 'asc' },
  })
  const staff = await c.tx.membership.findMany({
    where: { ...valid(now), user: { active: true, role: 'CASHIER' } },
    select: { department: { select: { code: true } }, user: { select: person } },
    orderBy: { user: { login: 'asc' } },
  })
  return { list, staff, serviceTypes, today: localDay(now), asOf: now }
}

export async function windowShifts(c: Context, query: Body) {
  check(c.can('收费窗口排班'), 403, '需要收费窗口排班权限')
  fields(query, 'windowId', 'day')
  const windowId = uid(query.windowId)
  const start = midnight(date(query.day))
  found(await c.tx.cashWindow.findUnique({ where: { id: windowId }, select: { id: true } }))
  const rows = await c.tx.cashWindowSchedule.findMany({
    where: { windowId, startAt: { lt: new Date(+start + 86400000) }, endAt: { gt: start } },
    select: shiftFields,
    orderBy: [{ startAt: 'asc' }, { position: 'asc' }],
  })
  return rows.map(({ duty, ...row }) => (c.can('在岗监管') ? { ...row, duty } : row))
}

// 只核对受影响的收费员。整窗停用或换科时，核对该窗口全部未结业务。
async function checkRelease(
  tx: Tx,
  windowId: string,
  removed: { id: string; login: string }[],
  all: boolean,
  remaining: string[],
) {
  if (!all && !removed.length) return
  const actor = all ? undefined : { in: removed.map((s) => s.login) }
  const scope = { windowId, cashierId: all ? undefined : { in: removed.map((s) => s.id) } }
  check(
    !(await tx.cashWindowSchedule.count({
      where: { ...scope, status: { in: ['DRAFT', 'PUBLISHED', 'IN_PROGRESS', 'EXCEPTION'] } },
    })),
    409,
    '请先处理该窗口未完成的排班，再停用窗口或解除授权',
  )
  check(
    !(await tx.cashierHandover.count({
      where: {
        OR: [{ fromSchedule: scope }, { toSchedule: scope }],
        status: { in: ['PENDING', 'EXCEPTION'] },
      },
    })),
    409,
    '请先处理待确认或异常交班',
  )
  check(
    !(await tx.cashierShiftRequest.count({
      where: {
        ...liveRequest(),
        OR: [
          { schedule: scope },
          { target: scope },
          { schedule: { windowId }, replacementId: scope.cashierId },
        ],
      },
    })),
    409,
    '请先处理待审批的调班申请',
  )
  check(
    !(await tx.bill.count({
      where: {
        claimedWindow: windowId,
        claimedBy: actor,
        status: '待缴费',
        claimedAt: { gt: new Date(Date.now() - 900000) },
        OR: [{ registrationId: null }, { registration: { expiresAt: { gt: new Date() } } }],
      },
    })),
    409,
    '请先完成收款或释放已认领的订单',
  )
  check(
    !(await tx.refund.count({
      where: {
        windowId,
        status: { in: ['待审核', '待核验'] },
        actor: remaining.length < 2 ? undefined : actor,
      },
    })),
    409,
    '请先处理该窗口待核验或待审核的退费',
  )
  const events = await tx.payment.groupBy({ where: { windowId, actor }, by: ['actor', 'day'] })
  if (events.length) {
    const closings = await tx.closing.findMany({
      where: { windowId, actor },
      select: { actor: true, day: true },
    })
    const done = new Set(closings.map((row) => row.actor + '/' + row.day))
    const missing = events.find((row) => !done.has(row.actor + '/' + row.day))
    check(!missing, 409, '请先完成工号 ' + missing?.actor + ' 在 ' + missing?.day + ' 的日结')
  }
}

// 旧客户端可省略新字段，编辑时保留旧值。新建窗口未指定编号时自动生成。
export async function setWindow(c: Context, b: Body) {
  fields(
    b,
    'id',
    'name',
    'active',
    'staff',
    'dept',
    'expectedVersion',
    'code',
    'location',
    'serviceType',
    'serviceHours',
  )
  const { tx } = c
  const old =
    b.id === undefined
      ? undefined
      : found(
          await tx.cashWindow.findUnique({
            where: { id: uid(b.id) },
            include: { staff: { select: { id: true, login: true } } },
          }),
        )
  if (old) check(old.version === ver(b.expectedVersion), 409, '窗口已变更，请刷新后重试')
  const active = flag(b.active)
  const logins = b.staff
  check(
    Array.isArray(logins) &&
      logins.every((x) => typeof x === 'string') &&
      new Set(logins).size === logins.length,
    400,
    '请勿重复授权收费员',
  )
  check(
    !active || logins.length > 0,
    400,
    '启用窗口前请至少勾选一名本科室收费员，暂不授权可先保存为停用',
  )
  const d = found(await tx.department.findFirst({ where: { code: str(b.dept) } }))
  check(
    d.active || (!active && old?.departmentId === d.id && !logins.length),
    409,
    '请先启用所属科室',
  )
  const users = await tx.user.findMany({
    where: {
      login: { in: logins },
      role: 'CASHIER',
      active: true,
      members: { some: { ...valid(), departmentId: d.id } },
    },
    select: { id: true },
  })
  check(users.length === logins.length, 409, '请核对收费员的任职科室及账号状态')
  const code =
    b.code === undefined
      ? (old?.code ?? 'CK-' + randomUUID().slice(0, 8).toUpperCase())
      : str(b.code, 24).toUpperCase()
  check(
    /^[A-Z0-9][A-Z0-9_-]{0,23}$/.test(code),
    400,
    '窗口编号须以字母或数字开头，仅支持字母、数字、短横线和下划线',
  )
  const serviceType =
    b.serviceType === undefined ? (old?.serviceType ?? serviceTypes[0]!) : str(b.serviceType, 20)
  check(serviceTypes.includes(serviceType), 400, '请选择有效的窗口类型')
  const serviceHours =
    b.serviceHours === undefined ? (old?.serviceHours ?? '') : str(b.serviceHours, 11)
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
  const [start = '', end = ''] = serviceHours.split('-')
  check(
    !serviceHours ||
      serviceHours === '全天' ||
      (clock.test(start) && clock.test(end) && start !== end),
    400,
    '服务时间请使用“08:00-17:00”格式，起止时间不能相同',
  )
  const location = b.location === undefined ? (old?.location ?? '') : str(b.location, 80)
  const name = str(b.name, 50)
  const duplicate = await tx.cashWindow.findFirst({
    where: { OR: [{ code }, { name }], ...(old ? { id: { not: old.id } } : {}) },
  })
  check(!duplicate, 409, duplicate?.code === code ? '窗口编号已存在' : '窗口名称已存在')
  const data = { code, name, location, serviceType, serviceHours, active, departmentId: d.id }
  if (!old)
    return tx.cashWindow.create({
      data: { ...data, staff: { connect: users } },
      select: { id: true },
    })
  if (serviceHours !== old.serviceHours) {
    const open = await tx.cashWindowSchedule.findMany({
      where: { windowId: old.id, status: { in: ['PUBLISHED', 'IN_PROGRESS', 'EXCEPTION'] } },
      select: { startAt: true, endAt: true },
    })
    check(
      open.every((s) => withinServiceHours(serviceHours, s.startAt, s.endAt)),
      409,
      '新服务时间未覆盖已发布或进行中的班次，请先调整窗口排班',
    )
  }
  const removed = old.staff.filter((s) => !logins.includes(s.login))
  await checkRelease(
    tx,
    old.id,
    removed,
    (old.active && !active) || old.departmentId !== d.id,
    logins,
  )
  return tx.cashWindow.update({
    where: { id: old.id, version: old.version },
    data: { ...data, staff: { set: users }, version: { increment: 1 } },
    select: { id: true },
  })
}
