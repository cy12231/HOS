import { check, changed, fields, flag, found, str, date, valid, ver, type Context } from './access'
import { localDay, midnight } from './database'
import { pagination } from './queries'
import { checkPending } from './assignments'

const periods = ['早班', '中班', '晚班']
export function interval(day: string, period: string) {
  const index = periods.indexOf(period)
  check(index >= 0, 400, '班次无效')
  const start = new Date(+midnight(day) + index * 8 * 3600000)
  return { start, end: new Date(+start + 8 * 3600000 - 1) }
}
export async function updateMember(
  c: Context,
  dept: string,
  login: string,
  b: Record<string, unknown>,
) {
  check(dept === c.dept, 403, '无权维护其他科室人员')
  fields(b, 'active', 'validFrom', 'validUntil', 'expectedVersion')
  const { tx, departmentId } = c
  const m = found(
    await tx.membership.findFirst({
      where: { departmentId, granted: true, user: { login, role: { in: ['DOCTOR', 'NURSE'] } } },
    }),
  )
  const active = flag(b.active)
  const validFrom = midnight(date(b.validFrom))
  const validUntil =
    b.validUntil === '' || b.validUntil === null
      ? null
      : new Date(+midnight(date(b.validUntil)) + 86400000)
  check(!validUntil || validUntil > validFrom, 400, '任职结束日期不可早于开始日期')
  const key = { departmentId, userId: m.userId }
  if (!active || validFrom > new Date() || (validUntil && validUntil <= new Date()))
    await checkPending(tx, m.userId, departmentId)
  const shifts = await tx.schedule.findMany({ where: { ...key, day: { gte: localDay() } } })
  for (const shift of shifts) {
    const { start, end } = interval(shift.day, shift.period)
    check(
      active && start >= validFrom && (!validUntil || end < validUntil),
      409,
      '请先调整任职期外的排班',
    )
  }
  changed(
    (
      await tx.membership.updateMany({
        where: { ...key, granted: true, version: ver(b.expectedVersion) },
        data: { active, validFrom, validUntil, version: { increment: 1 } },
      })
    ).count,
  )
  await tx.user.update({ where: { id: m.userId }, data: { version: { increment: 1 } } })
  if (!active || validFrom > new Date() || (validUntil && validUntil <= new Date()))
    await tx.session.deleteMany({ where: key })
  return { id: dept + '/' + login }
}
export async function scheduleList(c: Context, q: Record<string, unknown>) {
  fields(q, 'day', 'page', 'pageSize', 'staff', 'range')
  check(q.range === undefined || (q.range === 'upcoming' && q.day === undefined))
  const upcoming = q.range === 'upcoming'
  const day = date(q.day ?? localDay())
  const { skip, take, page, pageSize } = pagination(q)
  const where = {
    day: upcoming ? { gte: day } : day,
    departmentId: c.departmentId,
    ...(q.staff ? { member: { user: { login: str(q.staff) } } } : {}),
  }
  const total = await c.tx.schedule.count({ where })
  const summary = await c.tx.schedule.groupBy({ by: ['period'], where, _count: true })
  const eligible = await c.tx.membership.findMany({
    where: {
      ...valid(midnight(day)),
      // 未来生效的任职也可参与未来排班，保存时再逐班校验完整任职期限。
      validFrom: upcoming ? undefined : { lt: new Date(+midnight(day) + 86400000) },
      departmentId: c.departmentId,
      user: { active: true, role: { in: ['DOCTOR', 'NURSE'] } },
    },
    select: { user: { select: { login: true, name: true, identity: true } } },
    orderBy: { user: { login: 'asc' } },
  })
  const rows = await c.tx.schedule.findMany({
    where,
    skip,
    take,
    orderBy: [{ day: 'asc' }, { id: 'asc' }],
    include: {
      member: { select: { user: { select: { login: true, name: true, identity: true } } } },
    },
  })
  return {
    counts: Object.fromEntries(summary.map((g) => [g.period, g._count])),
    choices: eligible.map(({ user }) => ({
      label: user.name + ' · ' + user.identity.displayName,
      value: user.login,
    })),
    items: rows.map((s) => ({
      id: s.id,
      day: s.day,
      dept: c.dept,
      period: s.period,
      staff: s.member.user.login,
      name: s.member.user.name,
      role: s.member.user.identity.displayName,
      version: s.version,
    })),
    total,
    page,
    pageSize,
  }
}
export async function schedule(
  c: Context,
  id: string | undefined,
  b: Record<string, unknown>,
  remove = false,
) {
  fields(
    b,
    ...(remove
      ? ['expectedVersion']
      : ['staff', 'day', 'period', ...(id ? ['expectedVersion'] : [])]),
  )
  const { tx, departmentId } = c
  if (id) {
    const current = found(await tx.schedule.findFirst({ where: { id, departmentId } }))
    changed(Number(current.version === ver(b.expectedVersion)))
    check(
      !(await tx.clinicSlot.count({ where: { shiftId: id, status: { not: '已停诊' } } })),
      409,
      '请先停诊并处理相关门诊挂号',
    )
    if (remove) {
      changed(
        (await tx.schedule.deleteMany({ where: { id, departmentId, version: current.version } }))
          .count,
      )
      return { id }
    }
  }
  const day = date(b.day),
    period = str(b.period)
  const { start, end } = interval(day, period)
  const member = found(
    await tx.membership.findFirst({
      where: {
        ...valid(start, end),
        departmentId,
        user: { login: str(b.staff), active: true, role: { in: ['DOCTOR', 'NURSE'] } },
      },
    }),
  )
  const data = { departmentId, userId: member.userId, day, period }
  if (!id) return { id: (await tx.schedule.create({ data })).id }
  changed(
    (
      await tx.schedule.updateMany({
        where: { id, departmentId, version: ver(b.expectedVersion) },
        data: { ...data, version: { increment: 1 } },
      })
    ).count,
  )
  return { id }
}
