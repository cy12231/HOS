import { type Prisma } from '@prisma/client'
import { check, fields, found, date, str, type Context } from './access'
import { localDay, midnight } from './database'

export function scope(c: Context): Prisma.EncounterWhereInput {
  const { role, departmentId, uid } = c
  check(
    departmentId && ['NURSE', 'DOCTOR', 'DEPARTMENT_DIRECTOR'].includes(role),
    403,
    '无权访问患者',
  )
  if (role === 'DOCTOR') return { cancelledAt: null, departmentId, doctorId: uid }
  if (role === 'NURSE')
    return { cancelledAt: null, departmentId, care: { some: { nurseId: uid, active: true } } }
  return { cancelledAt: null, departmentId }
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
        !!q.from &&
        (q.from === localDay() || c.role === 'NURSE' || c.can('患者档案')) &&
        q.to === q.from,
      403,
      '工作台每次仅可查询一天',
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
    orderBy: [
      { startedAt: q.view === 'queue' && state === '候诊中' ? 'asc' : 'desc' },
      { id: 'asc' },
    ],
    include: {
      patient: true,
      ...(supervision
        ? {
            entries: {
              where: { kind: { in: ['EXAM' as const, 'PRESCRIPTION' as const] } },
              select: { kind: true, status: true },
            },
          }
        : {}),
      registration: {
        include: { slot: { select: { feeName: true } }, bill: { select: { status: true } } },
      },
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
    progress: supervision
      ? r.entries?.map((x) => (x.kind === 'EXAM' ? '检查' : '处方') + ' · ' + x.status).join('，')
      : undefined,
    seen: r.seen,
    acceptedAt: r.acceptedAt,
    finishedAt: r.finishedAt,
    calledAt: r.calledAt,
    queueNo: r.registration?.queueNo,
    feeName: r.registration?.slot.feeName,
    payment: r.registration?.bill?.status,
    registrationNo: r.registration?.number,
    recordVersion: r.recordVersion,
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
  let to = date(q.to ?? today)
  let from = date(q.from ?? (overview ? localDay(new Date(+midnight(to) - 6 * 86400000)) : to))
  if (overview) {
    // 兼容旧客户端传入的日期跨度，概览始终以服务器的上海业务日为结束日期。
    const span = +midnight(to) - +midnight(from)
    check(span >= 0 && span <= 6 * 86400000, 400, '科室概览仅支持最近七天')
    to = today
    from = localDay(new Date(+midnight(today) - span))
  }
  const range = windowFor(from, to)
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
  const slots = await c.tx.clinicSlot.findMany({
    where: { departmentId: c.departmentId, day: { gte: from, lte: to } },
    include: {
      registrations: {
        select: { patientId: true, activeKey: true, status: true, expiresAt: true, reason: true },
      },
    },
  })
  const shifts = c.can('科室排班')
    ? await c.tx.schedule.groupBy({
        by: ['period'],
        where: { departmentId: c.departmentId, day: { gte: overview ? today : from, lte: to } },
        _count: true,
      })
    : null
  const summary = slots.filter((s) => !overview || s.day === today)
  const appointments = summary
    .flatMap((s) =>
      s.registrations.map((r) => ({
        ...r,
        absent:
          r.reason === '爽约' ||
          (r.status === '待就诊' && Date.parse(s.day + 'T' + s.end + ':00+08:00') <= Date.now()),
      })),
    )
    .filter((r) => r.status !== '待缴费' && (r.activeKey || r.absent))
  const capacity = summary
    .filter((s) => s.status !== '已停诊' && s.status !== '草稿')
    .reduce((n, s) => n + s.capacity, 0)
  const remaining = summary
    .filter(
      (s) => s.status === '已发布' && Date.parse(s.day + 'T' + s.end + ':00+08:00') > Date.now(),
    )
    .reduce(
      (n, s) =>
        n +
        s.capacity -
        s.registrations.filter(
          (r) => r.activeKey && (r.status !== '待缴费' || r.expiresAt > new Date()),
        ).length,
      0,
    )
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
    shifts: shifts ? Object.fromEntries(shifts.map((s) => [s.period, s._count])) : null,
    patients: ids.size,
    seen,
    waiting: total - seen,
    bookings: new Set(appointments.map((r) => r.patientId)).size,
    remaining,
    registered: appointments.length,
    usage: capacity
      ? Math.round(
          (summary
            .filter((s) => s.status !== '已停诊' && s.status !== '草稿')
            .flatMap((s) => s.registrations)
            .filter((r) => r.activeKey && r.status !== '待缴费').length /
            capacity) *
            100,
        )
      : 0,
    absent: appointments.length
      ? Math.round((appointments.filter((r) => r.absent).length / appointments.length) * 100)
      : 0,
    bookingTrend: trend.map((t) => ({
      day: t.day,
      count: slots
        .filter((s) => s.day === t.day)
        .flatMap((s) => s.registrations)
        .filter((r) => r.activeKey && r.status !== '待缴费').length,
    })),
    doctors: [...doctors.values()].sort((a, b) => b.seen - a.seen),
  }
}

export async function workload(c: Context) {
  const day = localDay()
  const range = windowFor(day, day)
  const tx = c.tx
  if (c.role === 'DOCTOR') {
    check(c.can('接诊工作台'), 403)
    const visit = { ...scope(c), startedAt: range }
    const [slots, waiting, active, done, reports] = await Promise.all([
      c.can('我的出诊')
        ? tx.clinicSlot.count({
            where: {
              departmentId: c.departmentId,
              doctorId: c.uid,
              day,
              status: { in: ['已发布', '暂停'] },
            },
          })
        : null,
      tx.encounter.count({ where: { ...visit, seen: false } }),
      tx.encounter.count({ where: { ...visit, seen: true, finishedAt: null } }),
      tx.encounter.count({ where: { ...visit, finishedAt: { not: null } } }),
      c.can('检查检验')
        ? tx.clinicalEntry.count({
            where: { encounter: scope(c), authorId: c.uid, kind: 'EXAM', status: '报告待出' },
          })
        : null,
    ])
    return {
      今日出诊: slots,
      今日候诊: waiting,
      接诊中: active,
      今日已完成: done,
      '待发布报告（含往日）': reports,
    }
  }
  check(c.role === 'NURSE' && c.can('护理工作台'), 403)
  const encounter = scope(c)
  const patients = await tx.encounter.findMany({
    where: { ...encounter, care: { some: { active: true, nurseId: c.uid, completed: false } } },
    distinct: ['patientId'],
    select: { patientId: true },
  })
  const tasks = { kind: 'TASK' as const, assigneeId: c.uid, encounter }
  const [pending, complete, incidents, handovers] = await Promise.all([
    c.can('护理任务')
      ? tx.clinicalEntry.count({
          where: { ...tasks, status: { in: ['待执行', '进行中'] }, occurredAt: { lt: range.lt } },
        })
      : null,
    c.can('护理任务')
      ? tx.clinicalEntry.count({
          where: {
            kind: 'TASK',
            assigneeId: c.uid,
            status: '已完成',
            finishedAt: range,
            encounter: { departmentId: c.departmentId, cancelledAt: null },
          },
        })
      : null,
    c.can('护理记录')
      ? tx.clinicalEntry.count({
          where: {
            kind: 'INCIDENT',
            authorId: c.uid,
            occurredAt: range,
            encounter: { departmentId: c.departmentId, cancelledAt: null },
          },
        })
      : null,
    c.can('交接班')
      ? tx.clinicalEntry.count({
          where: {
            kind: 'HANDOVER',
            assigneeId: c.uid,
            occurredAt: range,
            encounter: { departmentId: c.departmentId, cancelledAt: null },
          },
        })
      : null,
  ])
  return {
    在护患者: patients.length,
    '未完成任务（含往日）': pending,
    今日完成任务: complete,
    今日登记异常: incidents,
    今日接班: handovers,
  }
}
