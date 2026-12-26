import type { CashWindowSchedule, CashierShiftRequest, Prisma } from '@prisma/client'
import { check, date, fields, found, str, ver, type Context } from './access'
import { midnight } from './database'
import { uid, type Body } from './outpatient'
import { pagination } from './queries'
import { checkPlanDependencies, hours, validatePlan, type Plan } from './window-calendar'
import { liveRequest } from './window-schedule'

const person = { select: { name: true, login: true } }
const shift = {
  select: {
    id: true,
    version: true,
    position: true,
    shiftName: true,
    startAt: true,
    endAt: true,
    window: { select: { name: true, code: true, department: { select: { name: true } } } },
  },
} as const
const open = ['WAITING_PARTNER', 'PENDING'] as const
type WithShifts = Pick<
  CashierShiftRequest,
  'kind' | 'applicantId' | 'replacementId' | 'requestedStart' | 'requestedEnd'
> & { schedule: CashWindowSchedule; target: CashWindowSchedule | null }
const canPublish = (c: Context) =>
  c.role === 'SUPER_ADMIN' && c.can('收费窗口排班') && c.can('发布排班')
const cashier = (c: Context) => c.role === 'CASHIER' && c.can('调班申请')
const belongs = (c: Context) => ({
  schedule: { departmentId: c.departmentId },
  OR: [{ applicantId: c.uid }, { replacementId: c.uid }],
})
const dayMs = 86400000

export async function requests(c: Context, q: Body) {
  const admin = c.role === 'SUPER_ADMIN' && c.can('调班审批')
  check(admin || cashier(c), 403)
  fields(q, 'page', 'pageSize', 'kind', 'status', 'view', 'keyword')
  const { skip, take, page, pageSize } = pagination(q)
  const now = new Date()
  const status = str(q.status ?? '', 24, true)
  const kind = str(q.kind ?? '', 16, true)
  const view = str(q.view ?? '', 16, true)
  check(['', 'CHANGE', 'SWAP', 'LEAVE'].includes(kind))
  check(
    ['', 'WAITING_PARTNER', 'PENDING', 'CANCELLED', 'REJECTED', 'APPROVED', 'EXPIRED'].includes(
      status,
    ),
  )
  check(['', 'mine', 'partner'].includes(view) && (!admin || !view))
  const keyword = str(q.keyword ?? '', 48, true)
  const filter: Prisma.CashierShiftRequestWhereInput[] = [
    { kind: { in: ['CHANGE', 'SWAP', 'LEAVE'] } },
  ]
  if (!admin) filter.push(belongs(c))
  if (view) filter.push(view === 'mine' ? { applicantId: c.uid } : { replacementId: c.uid })
  if (kind) filter.push({ kind: kind as 'CHANGE' | 'SWAP' | 'LEAVE' })
  if (status === 'EXPIRED') filter.push({ status: { in: [...open] }, NOT: liveRequest(now) })
  else if (status) {
    filter.push({ status: status as CashierShiftRequest['status'] })
    if (status === 'PENDING' || status === 'WAITING_PARTNER') filter.push(liveRequest(now))
  }
  if (keyword)
    filter.push({
      OR: [
        { applicant: { name: { contains: keyword } } },
        { applicant: { login: keyword } },
        { schedule: { window: { name: { contains: keyword } } } },
      ],
    })
  const where = { AND: filter }
  const rows = await c.tx.cashierShiftRequest.findMany({
    where,
    skip,
    take,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      version: true,
      kind: true,
      status: true,
      createdAt: true,
      applicant: person,
      replacement: person,
      reviewer: person,
      schedule: shift,
      target: shift,
      requestedStart: true,
      requestedEnd: true,
      reason: true,
      partnerConfirmedAt: true,
      reviewedAt: true,
      reviewNote: true,
      applicantId: true,
    },
  })
  const items = rows.map(({ applicantId, reason, ...r }) => {
    const mine = applicantId === c.uid
    const pending = r.status === 'PENDING' || r.status === 'WAITING_PARTNER'
    const deadline = Math.min(
      +r.schedule.startAt,
      +(r.target?.startAt ?? Infinity),
      +(r.requestedStart ?? Infinity),
    )
    // 同事只需确认工作安排，申请事由仅本人及审批人员可见。
    return {
      ...r,
      mine,
      reason: admin || mine ? reason : undefined,
      status: pending && deadline <= +now ? 'EXPIRED' : r.status,
      deadline: new Date(deadline),
    }
  })
  return {
    page,
    pageSize,
    items,
    total: await c.tx.cashierShiftRequest.count({ where }),
    canPublish: canPublish(c),
  }
}

export async function options(c: Context, q: Body) {
  check(cashier(c), 403)
  fields(q, 'day', 'id')
  const start = midnight(date(q.day))
  const now = new Date()
  const available: Prisma.CashWindowScheduleWhereInput = {
    departmentId: c.departmentId,
    status: 'PUBLISHED',
    publishedAt: { not: null },
    duty: 'WAITING',
    requests: { none: liveRequest(now) },
    swaps: { none: liveRequest(now) },
    incoming: null,
    outgoing: null,
    startAt: { gt: now, gte: start, lt: new Date(+start + dayMs) },
  }
  if (q.id === undefined) {
    const rows = await c.tx.cashWindowSchedule.findMany({
      where: { ...available, cashierId: c.uid },
      ...shift,
      orderBy: { startAt: 'asc' },
    })
    return { rows }
  }
  const s = found(
    await c.tx.cashWindowSchedule.findFirst({
      where: { ...available, id: uid(q.id), cashierId: c.uid, startAt: { gt: now } },
      include: {
        window: {
          select: {
            staff: {
              where: {
                id: { not: c.uid },
                active: true,
                role: 'CASHIER',
                members: {
                  some: {
                    departmentId: c.departmentId,
                    granted: true,
                    active: true,
                    validFrom: { lte: now },
                    OR: [{ validUntil: null }, { validUntil: { gt: now } }],
                  },
                },
              },
              select: { id: true, name: true, login: true },
              orderBy: { login: 'asc' },
            },
          },
        },
      },
    }),
  )
  const colleagues = s.window.staff
  const targets = await c.tx.cashWindowSchedule.findMany({
    where: {
      ...available,
      cashierId: { in: colleagues.map((x) => x.id) },
      position: s.position,
      window: { active: true, staff: { some: { id: c.uid } } },
    },
    select: { ...shift.select, member: { select: { user: person } } },
    orderBy: { startAt: 'asc' },
  })
  return { targets, people: colleagues.map((p) => ({ login: p.login, name: p.name })) }
}

function plan(s: CashWindowSchedule, cashierId: string): Plan {
  return {
    windowId: s.windowId,
    cashierId,
    startAt: s.startAt,
    endAt: s.endAt,
    position: s.position,
    shiftName: s.shiftName,
    templateId: s.templateId,
    remark: '',
  }
}

async function changes(c: Context, r: WithShifts, except?: string) {
  const { schedule: s, target, applicantId, replacementId, requestedStart, requestedEnd } = r
  check(
    s.cashierId === applicantId && (!replacementId || replacementId !== applicantId),
    409,
    '申请人员与排班不符',
  )
  const original = target ? [s, target] : [s]
  for (const row of original) {
    check(
      row.status === 'PUBLISHED' &&
        row.publishedAt &&
        row.duty === 'WAITING' &&
        +row.startAt > Date.now(),
      409,
      '原班次已变更或已开始',
    )
    await checkPlanDependencies(c, row.id, except)
    check(
      !(await c.tx.cashierHandover.count({
        where: { OR: [{ toScheduleId: row.id }, { fromScheduleId: row.id }] },
      })),
      409,
      '已有交接记录，不能调整',
    )
    await validatePlan(c, row, row.id)
  }
  const plans: Plan[] = []
  if (r.kind === 'CHANGE') {
    check(requestedStart && requestedEnd && !replacementId && !target)
    check(+s.startAt !== +requestedStart || +s.endAt !== +requestedEnd, 400, '调班时间与原班次相同')
    plans.push({
      ...plan(s, applicantId),
      startAt: requestedStart,
      endAt: requestedEnd,
      templateId: null,
      shiftName: '调班',
      remark: s.remark,
    })
  } else if (r.kind === 'SWAP') {
    check(
      target &&
        replacementId &&
        target.cashierId === replacementId &&
        target.departmentId === s.departmentId &&
        target.position === s.position,
      409,
      '换班须选择本科室的同岗位班次',
    )
    plans.push(plan(s, replacementId), plan(target, applicantId))
  } else {
    check(r.kind === 'LEAVE' && !target, 400, '不支持该申请类型')
    if (replacementId) plans.push(plan(s, replacementId))
  }
  for (const p of plans)
    await validatePlan(
      c,
      p,
      original.map((x) => x.id),
    )
  return { original, plans }
}

export async function apply(c: Context, b: Body) {
  check(cashier(c), 403)
  const kind = b.kind
  check(kind === 'CHANGE' || kind === 'SWAP' || kind === 'LEAVE', 400, '请选择申请类型')
  fields(
    b,
    'id',
    'expectedVersion',
    'kind',
    'reason',
    ...(kind === 'CHANGE'
      ? ['day', 'start', 'end']
      : kind === 'SWAP'
        ? ['targetId', 'targetVersion']
        : ['login']),
  )
  const schedule = found(
    await c.tx.cashWindowSchedule.findFirst({
      where: { id: uid(b.id), departmentId: c.departmentId, cashierId: c.uid },
    }),
  )
  check(schedule.version === ver(b.expectedVersion), 409, '原班次已变更')
  const reason = str(b.reason, 200)
  let target = null,
    requestedStart = null,
    requestedEnd = null,
    replacementId = null
  if (kind === 'CHANGE') {
    const day = midnight(date(b.day))
    const { startMinute, endMinute } = hours(b)
    requestedStart = new Date(+day + startMinute * 60000)
    requestedEnd = new Date(+day + endMinute * 60000 + (endMinute < startMinute ? dayMs : 0))
  } else if (kind === 'SWAP') {
    target = found(
      await c.tx.cashWindowSchedule.findFirst({
        where: {
          id: uid(b.targetId),
          departmentId: c.departmentId,
          status: 'PUBLISHED',
          cashierId: { not: c.uid },
          window: { staff: { some: { id: c.uid } } },
        },
      }),
    )
    check(target.version === ver(b.targetVersion), 409, '对方班次已变更')
    replacementId = target.cashierId
  } else if (b.login) {
    const person = found(
      await c.tx.cashWindow.findFirst({
        where: { id: schedule.windowId },
        select: {
          staff: {
            where: { login: str(b.login, 10), role: 'CASHIER', active: true },
            select: { id: true },
          },
        },
      }),
    )
    replacementId = found(person.staff[0]).id
  }
  const data = {
    kind: kind as 'CHANGE' | 'SWAP' | 'LEAVE',
    applicantId: c.uid,
    reason,
    requestedStart,
    requestedEnd,
    replacementId,
  }
  await changes(c, { ...data, schedule, target })
  return c.tx.cashierShiftRequest.create({
    data: {
      ...data,
      scheduleId: schedule.id,
      targetId: target?.id,
      status: replacementId ? 'WAITING_PARTNER' : 'PENDING',
      createdAt: new Date(),
    },
    select: { id: true, version: true, status: true },
  })
}

// 原班次保留为取消记录，先释放这组时段，再发布替换班次，避免交换时触发人员重叠约束。
async function replace(c: Context, r: WithShifts & { id: string }) {
  const { original, plans } = await changes(c, r, r.id)
  const logs: { target: string; action: string }[] = []
  for (const s of original) {
    await c.tx.cashWindowSchedule.update({
      where: { id: s.id, version: s.version, status: 'PUBLISHED', duty: 'WAITING' },
      data: {
        status: 'CANCELLED',
        version: { increment: 1 },
        remark: [s.remark, '审批通过，原班次取消'].filter(Boolean).join('\n'),
      },
    })
    logs.push({ target: s.id, action: '审批取消原班次' })
  }
  for (const p of plans) {
    const item = await c.tx.cashWindowSchedule.create({
      data: {
        ...p,
        createdBy: c.uid,
        departmentId: r.schedule.departmentId,
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
      select: { id: true },
    })
    logs.push({ target: item.id, action: '审批发布调整班次' })
  }
  await c.tx.audit.createMany({
    data: logs.map((x) => ({
      ...x,
      requestId: c.requestId,
      actor: c.login,
      role: c.role,
      dept: r.schedule.departmentId,
      result: '成功',
    })),
  })
}

export function decide(action: 'withdraw' | 'partner' | 'review') {
  return async (c: Context, b: Body) => {
    const admin = action === 'review'
    check(admin ? c.role === 'SUPER_ADMIN' && c.can('调班审批') : cashier(c), 403)
    fields(
      b,
      'id',
      'expectedVersion',
      ...(admin
        ? ['agree', 'note', 'confirmVacancy']
        : action === 'partner'
          ? ['agree', 'note']
          : []),
    )
    const id = uid(b.id)
    const r = found(
      await c.tx.cashierShiftRequest.findFirst({
        where: { id, ...(admin ? {} : belongs(c)) },
        include: { schedule: true, target: true },
      }),
    )
    check(r.version === ver(b.expectedVersion), 409, '申请已变更，请刷新')
    check(r.status === 'WAITING_PARTNER' || r.status === 'PENDING', 409, '申请已经处理')
    check(
      await c.tx.cashierShiftRequest.count({ where: { id, ...liveRequest() } }),
      409,
      '时段已开始，申请失效，原排班不变',
    )
    const data: Prisma.CashierShiftRequestUncheckedUpdateInput = { version: { increment: 1 } }
    if (action === 'withdraw') {
      check(r.applicantId === c.uid, 403)
      data.status = 'CANCELLED'
    } else {
      check(typeof b.agree === 'boolean')
      const note = str(b.note ?? '', 200, true)
      check(b.agree || note, 400, '请填写拒绝原因')
      if (action === 'partner') {
        check(r.replacementId === c.uid && r.applicantId !== c.uid, 403, '仅限指定同事确认')
        check(r.status === 'WAITING_PARTNER', 409, '请勿重复确认')
        if (b.agree) {
          await changes(c, r, r.id)
          data.partnerConfirmedAt = new Date()
          data.status = 'PENDING'
        } else {
          data.reviewNote = note
          data.status = 'REJECTED'
        }
      } else {
        check(r.applicantId !== c.uid && r.replacementId !== c.uid, 403, '不能审批本人参与的申请')
        check(
          r.status === 'PENDING' && (!r.replacementId || r.partnerConfirmedAt),
          409,
          '请先等待对方确认',
        )
        if (b.agree) {
          check(canPublish(c), 403, '审批通过需要收费窗口排班和发布排班权限')
          check(
            r.kind !== 'LEAVE' || r.replacementId || b.confirmVacancy === true,
            409,
            '请确认本班次将空缺，并另行安排人员',
          )
          await replace(c, r)
        }
        data.status = b.agree ? 'APPROVED' : 'REJECTED'
        data.reviewerId = c.uid
        data.reviewedAt = new Date()
        data.reviewNote = note
      }
    }
    return c.tx.cashierShiftRequest.update({
      where: { id, version: r.version, status: r.status },
      data,
      select: { id: true, version: true, status: true },
    })
  }
}
