import { check, date, fields, str, type Context } from './access'
import { localDay, midnight } from './database'
import { uid, type Body } from './outpatient'
import { online } from './window-billing'
import { withinServiceHours } from './window-calendar'
import { waitingForHandover } from './window-schedule'

const dayMs = 86400000
const minutes = (ms: number) => Math.max(0, Math.floor(ms / 60000))
function bucket(id: string, name = id) {
  return {
    id,
    name,
    received: 0,
    refunded: 0,
    net: 0,
    charges: 0,
    refunds: 0,
    shifts: 0,
    signed: 0,
    late: 0,
    early: 0,
    absent: 0,
    settled: 0,
    discrepancies: 0,
  }
}
type Bucket = ReturnType<typeof bucket>
function get(map: Map<string, Bucket>, id: string, name = id) {
  if (!map.has(id)) map.set(id, bucket(id, name))
  return map.get(id)!
}
type Alert = {
  id: string
  windowId: string
  day: string
  actor: string
  type: string
  status: '待处理' | '已处理' | '提醒'
  detail: string
  shift?: string
  reviewDay?: string
  startAt?: Date
  endAt?: Date
  target: '在岗监管' | '收费窗口排班' | '交接班记录' | '财务监管'
  action?: { command: 'shiftAbsent' | 'handoverResolve'; id: string; expectedVersion: number }
}
type Ledger = { day: string; actor: string; windowId: string; net: number; closed?: number }
const key = (v: Pick<Ledger, 'day' | 'windowId' | 'actor'>) =>
  [v.day, v.windowId, v.actor].join('/')
const yuan = (cents: number) => '¥' + (cents / 100).toFixed(2)

export async function windowOperations(c: Context, q: Body, monitor: boolean) {
  check(
    c.role === 'SUPER_ADMIN' && c.can('财务监管') && c.can('在岗监管') && c.can('交接班记录'),
    403,
    '查看窗口综合数据需要财务监管、在岗监管和交接班记录权限',
  )
  fields(q, 'from', 'to', 'windowId', 'departmentId', 'actor')
  const { tx } = c,
    now = new Date(),
    today = localDay(now)
  const from = date(q.from ?? today),
    to = date(q.to ?? today)
  const start = midnight(from),
    end = new Date(+midnight(to) + dayMs)
  check(from <= to && +end - +start <= 31 * dayMs, 400, '请选择连续 1 至 31 天')
  const windowId = q.windowId === undefined ? undefined : uid(q.windowId)
  const departmentId = q.departmentId === undefined ? undefined : uid(q.departmentId)
  const actor = q.actor === undefined ? undefined : str(q.actor, 40)
  const desks = await tx.cashWindow.findMany({
    where: { id: { not: online.windowId } },
    select: {
      id: true,
      code: true,
      name: true,
      active: true,
      scheduleEnabled: true,
      serviceHours: true,
      department: { select: { id: true, name: true, active: true } },
    },
    orderBy: { name: 'asc' },
  })
  const selected = desks.filter(
    (w) => (!windowId || w.id === windowId) && (!departmentId || w.department.id === departmentId),
  )
  const byId = new Map(selected.map((w) => [w.id, w]))
  const scope = { windowId: { in: [...byId.keys()] }, day: { gte: from, lte: to }, actor }
  const total = bucket('total', '合计'),
    days = new Map<string, Bucket>(),
    windows = new Map<string, Bucket>(),
    cashiers = new Map<string, Bucket>(),
    channels = new Map<string, Bucket>()
  for (let t = +start; t < +end; t += dayMs) get(days, localDay(new Date(t)))
  for (const w of selected) get(windows, w.id, w.name)
  const groups = (day: string, id: string, login: string) => [
    total,
    days.get(day)!,
    windows.get(id)!,
    get(cashiers, login),
  ]
  const alerts: Alert[] = []
  const ledger = new Map<string, Ledger>()
  // 日结按营业日、窗口及工号核对。班结是跨日班次快照，不再累加到流水。
  const payments = await tx.payment.groupBy({
    by: ['windowId', 'day', 'actor', 'kind', 'channel'],
    where: scope,
    _sum: { amount: true },
    _count: { _all: true },
  })
  for (const p of payments) {
    const amount = p._sum.amount ?? 0,
      refund = p.kind === '退款',
      delta = refund ? -amount : amount
    if (monitor) {
      const k = key(p),
        entry = ledger.get(k) ?? { day: p.day, windowId: p.windowId, actor: p.actor, net: 0 }
      entry.net += delta
      ledger.set(k, entry)
    } else {
      for (const b of [...groups(p.day, p.windowId, p.actor), get(channels, p.channel)]) {
        b[refund ? 'refunded' : 'received'] += amount
        b[refund ? 'refunds' : 'charges'] += p._count._all
        b.net += delta
      }
    }
  }
  if (monitor) {
    const closings = await tx.closing.findMany({
      where: scope,
      select: { windowId: true, day: true, actor: true, net: true },
    })
    for (const r of closings) {
      const k = key(r)
      ledger.set(k, {
        day: r.day,
        actor: r.actor,
        windowId: r.windowId,
        net: ledger.get(k)?.net ?? 0,
        closed: r.net,
      })
    }
    for (const [k, r] of ledger) {
      if (r.closed === r.net || (r.closed === undefined && r.day >= today)) continue
      alerts.push({
        id: k,
        day: r.day,
        actor: r.actor,
        windowId: r.windowId,
        type: r.closed === undefined ? '未日结' : '日结差异',
        status: '待处理',
        target: '财务监管',
        detail:
          '流水净额 ' +
          yuan(r.net) +
          (r.closed === undefined ? '，请联系收费员核对日结。' : '，日结净额 ' + yuan(r.closed)),
      })
    }
  }
  const live = monitor && from <= today && today <= to
  const shifts = await tx.cashWindowSchedule.findMany({
    where: {
      windowId: scope.windowId,
      publishedAt: { not: null },
      ...(actor ? { member: { user: { login: actor } } } : {}),
      AND: [
        {
          OR: [
            { status: { in: ['PUBLISHED', 'IN_PROGRESS', 'EXCEPTION', 'COMPLETED'] } },
            { duty: 'ABSENT' },
          ],
        },
        {
          OR: [
            { startAt: { gte: start, lt: end } },
            ...(live
              ? [
                  {
                    startAt: { lt: start },
                    status: { in: ['IN_PROGRESS' as const, 'EXCEPTION' as const] },
                  },
                  { startAt: { lt: start }, endAt: { gt: start }, status: 'PUBLISHED' as const },
                ]
              : []),
          ],
        },
      ],
    },
    select: {
      id: true,
      version: true,
      windowId: true,
      cashierId: true,
      status: true,
      duty: true,
      position: true,
      shiftName: true,
      startAt: true,
      endAt: true,
      member: { select: { user: { select: { login: true, name: true } } } },
      attendance: {
        where: { event: { in: ['SIGN_IN', 'SIGN_OUT'] } },
        select: { event: true, time: true },
      },
      closing: { select: { difference: true } },
      incoming: { select: { status: true, createdAt: true } },
      outgoing: {
        select: {
          id: true,
          version: true,
          status: true,
          exceptionReason: monitor,
          createdAt: true,
          reviewedBy: true,
          toSchedule: { select: { endAt: true } },
        },
      },
      ...(monitor ? { _count: { select: { payments: true } } } : {}),
    },
    orderBy: { startAt: 'desc' },
  })
  const waiting = await waitingForHandover(
    tx,
    live ? shifts.filter((s) => s.status === 'IN_PROGRESS' && !s.incoming && s.endAt > now) : [],
  )
  const staffed = new Set<string>()
  for (const s of shifts) {
    const w = byId.get(s.windowId)!,
      user = s.member.user,
      day = localDay(s.startAt)
    const enabled = w.scheduleEnabled && w.active && w.department.active
    const signIn = s.attendance.find((e) => e.event === 'SIGN_IN')?.time,
      signOut = s.attendance.find((e) => e.event === 'SIGN_OUT')?.time
    const late = signIn ? minutes(+signIn - +s.startAt) : 0,
      early = signOut ? minutes(+s.endAt - +signOut) : 0
    const diff = s.closing?.difference ?? 0
    if (!monitor) {
      for (const b of groups(day, s.windowId, user.login)) {
        b.shifts++
        if (signIn) b.signed++
        if (late) b.late++
        if (early) b.early++
        if (s.duty === 'ABSENT') b.absent++
        if (s.closing) b.settled++
        if (diff) b.discrepancies++
      }
      continue
    }
    if (
      s.position === 'PRIMARY' &&
      s.status === 'IN_PROGRESS' &&
      s.duty === 'ON_DUTY' &&
      s.startAt <= now &&
      now < s.endAt
    )
      staffed.add(w.id)
    const add = (
      type: string,
      detail: string,
      status: Alert['status'] = '待处理',
      target: Alert['target'] = '在岗监管',
      action?: Alert['action'],
    ) => {
      alerts.push({
        id: s.id + '/' + type,
        windowId: w.id,
        actor: user.login,
        day,
        shift: s.shiftName,
        reviewDay:
          target === '交接班记录' && (s.outgoing || s.incoming)
            ? localDay((s.outgoing ?? s.incoming)!.createdAt)
            : day,
        startAt: s.startAt,
        endAt: s.endAt,
        type,
        detail,
        status,
        target,
        action,
      })
    }
    if (live && s.status === 'IN_PROGRESS' && s.startAt <= now && now < s.endAt) {
      if (waiting.has(s.id))
        add('等待交班', '已签到，上一班尚未提交交接，暂停办理窗口业务。', '提醒')
      else if (s.incoming?.status === 'PENDING')
        add('待确认接班', '已签到，请提醒接班人在交接班管理中确认接班。', '提醒', '交接班记录')
    }
    if (s.duty === 'ABSENT') add('缺勤', '管理员已确认缺勤。', '已处理')
    else if (enabled && s.status === 'PUBLISHED' && now >= s.startAt) {
      if (now >= s.endAt)
        add(
          '过班未签到',
          '请核实出勤情况，确认缺勤后将取消该班次。',
          '待处理',
          '在岗监管',
          c.can('发布排班')
            ? { command: 'shiftAbsent', id: s.id, expectedVersion: s.version }
            : undefined,
        )
      else add('未到岗', '已到开班时间，请联系收费员签到。', '提醒')
    }
    if (s.status === 'EXCEPTION') add('班次异常', '请核对排班与签到记录。')
    if (late && day >= from) add('迟到', '迟到 ' + late + ' 分钟', '提醒')
    if (early) add('提前签退', '提前 ' + early + ' 分钟', '提醒')
    const h = s.outgoing
    const overdue = h?.status === 'PENDING' && h.toSchedule && h.toSchedule.endAt <= now
    const pending = h?.status === 'EXCEPTION' || overdue
    if (diff || pending || h?.reviewedBy) {
      const detail = [
        diff ? '现金差额 ' + yuan(diff) : '',
        h?.exceptionReason || (overdue ? '接班时段已结束，请核实交接情况。' : ''),
      ]
        .filter(Boolean)
        .join(' · ')
      add(
        diff ? '现金差异' : overdue ? '接班超时' : '交接异常',
        detail,
        h?.reviewedBy ? '已处理' : '待处理',
        '交接班记录',
        h && pending && c.can('异常交班审批')
          ? { command: 'handoverResolve', id: h.id, expectedVersion: h.version }
          : undefined,
      )
    }
    if (s.status === 'IN_PROGRESS' && now >= s.endAt && !pending && h?.status !== 'PENDING') {
      if (!s.closing && s._count.payments) add('未班结', '班次有流水，请联系收费员班结后签退。')
      else add('超时未签退', '班次已结束，请联系收费员签退。')
    }
  }
  if (live && !actor) {
    for (const w of selected) {
      if (
        w.active &&
        w.department.active &&
        w.scheduleEnabled &&
        w.serviceHours &&
        withinServiceHours(w.serviceHours, now, new Date(+now + 1)) &&
        !staffed.has(w.id)
      )
        alerts.push({
          id: w.id + '/gap',
          windowId: w.id,
          actor: '',
          day: today,
          type: '主岗空缺',
          detail: '当前在服务时间内，无在岗主岗，请核查排班或暂离情况。',
          status: '待处理',
          target: '收费窗口排班',
        })
    }
  }
  const logins = monitor
    ? [...new Set(alerts.map((a) => a.actor).filter(Boolean))]
    : [...cashiers.keys()]
  const people = await tx.user.findMany({
    where: { login: { in: logins } },
    select: { login: true, name: true },
  })
  const names = new Map(people.map((u) => [u.login, u.name + '（' + u.login + '）']))
  const info = {
    now,
    from,
    to,
    desks: desks.map(({ id, name, code, department }) => ({
      id,
      name,
      code,
      departmentId: department.id,
      department: department.name,
    })),
  }
  if (monitor) {
    const rank = { 待处理: 0, 提醒: 1, 已处理: 2 }
    alerts.sort(
      (a, b) =>
        rank[a.status] - rank[b.status] || b.day.localeCompare(a.day) || a.id.localeCompare(b.id),
    )
    return {
      ...info,
      alerts: alerts.map((a) => ({ ...a, cashier: names.get(a.actor) ?? a.actor })),
    }
  }
  for (const [login, b] of cashiers) b.name = names.get(login) ?? login
  const ranked = (map: Map<string, Bucket>) =>
    [...map.values()].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name, 'zh-CN'))
  return {
    ...info,
    total,
    days: [...days.values()],
    windows: ranked(windows),
    cashiers: ranked(cashiers),
    channels: ranked(channels),
  }
}
