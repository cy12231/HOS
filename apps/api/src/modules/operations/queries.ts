import { type Prisma } from '@prisma/client'
import { check, fields, found, date, str, type Context } from './access'
import { localDay, midnight } from './database'

function scope(c: Context): Prisma.EncounterWhereInput {
  const { role, departmentId, uid } = c
  check(departmentId && role !== 'SUPER_ADMIN', 403, '无权访问患者')
  if (role === 'DOCTOR') return { departmentId, doctorId: uid }
  if (role === 'NURSE') return { departmentId, care: { some: { nurseId: uid, active: true } } }
  return { departmentId }
}
function windowFor(from: string, to: string) {
  const gte = midnight(from),
    lt = new Date(+midnight(to) + 86400000)
  check(lt > gte && +lt - +gte <= 366 * 86400000, 400, '请选择不超过一年的有效日期范围')
  return { gte, lt }
}
function integer(v: unknown, defaultValue: number, max: number) {
  if (v === undefined) return defaultValue
  check(typeof v === 'string' && /^[1-9]\d*$/.test(v) && Number(v) <= max)
  return Number(v)
}
export function pagination(q: Record<string, unknown>) {
  const page = integer(q.page, 1, 100000),
    pageSize = integer(q.pageSize, 10, 100)
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize }
}
export async function encounters(
  c: Context,
  q: Record<string, unknown>,
  patient?: string,
  id?: string,
) {
  fields(q, 'page', 'pageSize', 'keyword', 'status', 'from', 'to', 'view')
  const supervision = q.view === 'supervision'
  if (supervision)
    check(c.role === 'DEPARTMENT_DIRECTOR' && !id && !patient, 403, '无权查看监管数据')
  if (q.view === 'queue')
    check(
      !patient &&
        !id &&
        ['NURSE', 'DOCTOR'].includes(c.role) &&
        q.from === localDay() &&
        q.to === q.from,
      403,
      '仅可读取当天工作台',
    )
  const view =
    c.role === 'DEPARTMENT_DIRECTOR'
      ? supervision
        ? '业务监管'
        : '科室患者'
      : c.role === 'DOCTOR'
        ? q.view === 'queue'
          ? '接诊工作台'
          : '患者档案'
        : '护理工作台'
  check(c.can(view), 403, '无权访问患者')
  check(q.view === undefined || ['queue', 'supervision'].includes(String(q.view)))
  const { page, pageSize, skip, take } = pagination(q)
  const key = str(q.keyword ?? '', 60, true)
  const state = q.status ?? ''
  check(['', '已接诊', '候诊中'].includes(String(state)))
  const where: Prisma.EncounterWhereInput = {
    ...scope(c),
    number: id,
    patient: patient ? { number: patient } : undefined,
    startedAt: q.from || q.to ? windowFor(date(q.from), date(q.to)) : undefined,
    seen: state ? state === '已接诊' : undefined,
    OR: key
      ? [
          { number: { contains: key } },
          { patient: { name: { contains: key } } },
          { patient: { number: { contains: key } } },
        ]
      : undefined,
  }
  const total = await c.tx.encounter.count({ where })
  if (patient || id) found(total || null)
  const rows = await c.tx.encounter.findMany({
    where,
    skip,
    take,
    orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
    include: {
      patient: true,
      doctor: { select: { user: { select: { login: true, name: true } } } },
      care: {
        where: { active: true, ...(c.role === 'NURSE' ? { nurseId: c.uid } : {}) },
        select: { completed: true },
      },
    },
  })
  const items = rows.map((r) => ({
    id: r.number,
    patientNo: r.patient.number,
    name: r.patient.name,
    sex: r.patient.sex,
    age: r.patient.age,
    dept: c.dept,
    doctor: r.doctor.user.login,
    doctorName: r.doctor.user.name,
    seen: r.seen,
    day: localDay(r.startedAt),
    time: new Date(+r.startedAt + 8 * 3600000).toISOString().slice(11, 16),
    care: !r.care.length ? '待分配' : r.care.every((a) => a.completed) ? '已完成' : '护理中',
  }))
  return id ? found(items[0]) : { items, total, page, pageSize }
}
export async function report(c: Context, q: Record<string, unknown>) {
  fields(q, 'from', 'to', 'view')
  check(q.view === undefined || q.view === 'overview')
  const today = localDay()
  const overview = q.view === 'overview'
  check(c.can(overview ? '科室概览' : '运营统计'), 403, '无权查看科室报告')
  const to = date(q.to ?? today),
    from = date(q.from ?? to)
  const range = windowFor(from, to)
  if (overview) check(to === today && +range.lt - +range.gte <= 7 * 86400000)
  const where = { ...scope(c), startedAt: range }
  const visits = await c.tx.encounter.findMany({
    where,
    select: {
      patientId: true,
      doctorId: true,
      seen: true,
      startedAt: true,
      doctor: { select: { user: { select: { login: true, name: true, photo: true } } } },
    },
  })
  const trend = []
  for (let t = +range.gte; t < +range.lt; t += 86400000)
    trend.push({ day: localDay(new Date(t)), count: 0 })
  const doctors = new Map<
    string,
    { id: string; name: string; photo: number; seen: number; waiting: number }
  >()
  const ids = new Set<string>()
  let seen = 0,
    total = 0
  for (const v of visits) {
    if (v.seen) trend[Math.floor((+v.startedAt - +range.gte) / 86400000)]!.count++
    if (overview && localDay(v.startedAt) !== today) continue
    total++
    if (v.seen) seen++
    ids.add(v.patientId)
    const u = v.doctor.user
    const row = doctors.get(v.doctorId) ?? {
      id: u.login,
      name: u.name,
      photo: u.photo,
      seen: 0,
      waiting: 0,
    }
    row[v.seen ? 'seen' : 'waiting']++
    doctors.set(v.doctorId, row)
  }
  return {
    from,
    to,
    trend,
    total,
    patients: ids.size,
    seen,
    waiting: total - seen,
    doctors: [...doctors.values()],
  }
}
