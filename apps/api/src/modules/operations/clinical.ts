import { createHash } from 'node:crypto'
import type { Request } from 'express'
import type { Prisma, ClinicalKind } from '@prisma/client'
import { check, changed, fields, flag, found, str, valid, ver, date, type Context } from './access'
import { midnight } from './database'
import { pagination, scope } from './queries'
import { resolveLine, billEntry, type Line } from './billing'
import { moveCare } from './assignments'

export const resources = {
  orders: ['ORDER', '医嘱管理', '开具医嘱'],
  'exam-requests': ['EXAM', '检查检验', '提交检查检验申请'],
  prescriptions: ['PRESCRIPTION', '处方管理', '开具处方'],
  'nursing-tasks': ['TASK', '护理任务', '创建护理任务'],
  'vital-signs': ['VITAL', '生命体征', '采集生命体征'],
  'status-events': ['STATUS', '护理记录', '记录患者状态'],
  'nursing-records': ['NURSING', '护理记录', '登记护理措施'],
  incidents: ['INCIDENT', '护理记录', '登记护理异常'],
  handovers: ['HANDOVER', '交接班', '交接护理分工'],
} as const
export function resource(key: string) {
  check(Object.hasOwn(resources, key), 404, '未找到该业务')
  return resources[key as keyof typeof resources]
}
type Body = Record<string, unknown>
type Receipt = { id: string; version?: number; status?: string }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// 已核对页面权限和就诊范围。回执只存对象标识及状态，正文不进入回执和审计表。
export async function once(c: Context, r: Request, perform: () => Promise<Receipt>) {
  const token = r.get('idempotency-key')
  check(token && /^[a-zA-Z0-9_-]{8,100}$/.test(token), 400, '缺少有效的提交标识，请刷新后再试')
  const key = digest([c.uid, c.departmentId, token])
  const fingerprint = digest([r.method, r.path, r.body])
  const prior = await c.tx.clinicalReceipt.findUnique({ where: { key } })
  if (prior) {
    check(prior.fingerprint === fingerprint, 409, '提交标识已被使用，请核对记录')
    return prior.response as Receipt
  }
  const response = await perform()
  await c.tx.clinicalReceipt.create({ data: { key, fingerprint, response } })
  return response
}

export async function visit(c: Context, number: string) {
  check(c.role === 'DOCTOR' || c.role === 'NURSE', 403, '无权访问就诊')
  return found(
    await c.tx.encounter.findFirst({
      where: { ...scope(c), number },
      select: {
        id: true,
        number: true,
        seen: true,
        recordVersion: true,
        patientId: true,
        finishedAt: true,
        registrationId: true,
        acceptedAt: true,
        care: {
          where: { active: true, ...(c.role === 'NURSE' ? { nurseId: c.uid } : {}) },
          select: { completed: true },
        },
      },
    }),
  )
}
type Visit = Awaited<ReturnType<typeof visit>>
export async function accept(c: Context, v: Visit, b: Body) {
  fields(b)
  const updated = await c.tx.encounter.updateMany({
    where: { id: v.id, departmentId: c.departmentId, doctorId: c.uid, seen: false },
    data: { seen: true, acceptedAt: new Date() },
  })
  check(updated.count === 1, 409, '已接诊或分工发生变化，请刷新候诊列表')
  if (v.registrationId)
    changed(
      (
        await c.tx.registration.updateMany({
          where: { id: v.registrationId, status: '候诊中' },
          data: { status: '接诊中' },
        })
      ).count,
    )
  return { id: v.number, status: '已接诊' }
}

const person = { select: { name: true, login: true } }
export async function versions(c: Context, v: Visit) {
  const releases = await c.tx.release.findMany({ where: { source: v.id } })
  const rows = await c.tx.recordVersion.findMany({
    where: { encounterId: v.id },
    orderBy: { version: 'desc' },
    include: { author: person },
  })
  return {
    id: v.number,
    version: v.recordVersion,
    acceptedAt: v.acceptedAt,
    items: rows.map((r) => ({
      version: r.version,
      submitted: r.submitted,
      publication: releases.find((x) => x.version === r.version)?.withdrawnAt
        ? '已撤回'
        : releases.some((x) => x.version === r.version)
          ? '已发布'
          : undefined,
      author: r.author.name,
      createdAt: r.createdAt,
      complaint: r.complaint,
      present: r.present,
      past: r.past,
      allergies: r.allergies,
      diagnosis: r.diagnosis,
      note: r.note,
      reason: r.reason,
    })),
  }
}

export async function saveRecord(c: Context, v: Visit, b: Body) {
  fields(
    b,
    'expectedVersion',
    'submitted',
    'complaint',
    'present',
    'past',
    'allergies',
    'diagnosis',
    'note',
    'reason',
  )
  check(v.seen, 409, '请先开始接诊')
  const previous = b.expectedVersion === 0 ? 0 : ver(b.expectedVersion)
  const submitted = flag(b.submitted)
  const text = (key: string) => str(b[key] ?? '', 2000, true)
  const data = {
    complaint: text('complaint'),
    present: text('present'),
    past: text('past'),
    allergies: text('allergies'),
    diagnosis: text('diagnosis'),
    note: text('note'),
  }
  check(Object.values(data).some(Boolean), 400, '请填写病历内容')
  if (submitted) check(data.complaint && data.diagnosis, 400, '提交前请填写主诉和诊断')
  const reason = str(b.reason ?? '', 300, true)
  const signed = await c.tx.recordVersion.findFirst({
    where: { encounterId: v.id, submitted: true },
    select: { version: true },
  })
  if (signed) check(reason, 400, '修订已提交的病历需填写修改原因')
  changed(
    (
      await c.tx.encounter.updateMany({
        where: {
          id: v.id,
          doctorId: c.uid,
          departmentId: c.departmentId,
          seen: true,
          recordVersion: previous,
        },
        data: { recordVersion: { increment: 1 } },
      })
    ).count,
  )
  const version = previous + 1
  await c.tx.recordVersion.create({
    data: { ...data, reason, version, submitted, authorId: c.uid, encounterId: v.id },
  })
  return {
    id: v.number + ' / 第 ' + version + ' 版',
    version,
    status: submitted ? '已提交' : '草稿',
  }
}

function timestamp(value: unknown, future = false) {
  const s = str(value, 35)
  check(
    /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|\+08:00)$/.test(s),
    400,
    '请提供完整日期和时间',
  )
  date(s.slice(0, 10))
  const at = new Date(s)
  check(
    Number.isFinite(+at) && (future || +at <= Date.now() + 60000),
    400,
    '记录时间不能晚于当前时间',
  )
  return at
}
function measure(b: Body, key: string, whole = false) {
  const n = b[key]
  check(
    typeof n === 'number' && Number.isFinite(n) && n > 0 && (!whole || Number.isSafeInteger(n)),
    400,
    '请检查体征数值及单位',
  )
  return n
}

export async function createEntry(c: Context, v: Visit, kind: ClinicalKind, b: Body) {
  const lines: Line[] = []
  if (c.role === 'DOCTOR')
    check(v.seen && !v.finishedAt, 409, '请先开始接诊，已结束的就诊不可继续开单')
  else
    check(
      v.care.some((a) => !a.completed),
      409,
      '本次护理已完成，无法继续登记',
    )
  const data: Prisma.ClinicalEntryUncheckedCreateInput = {
    encounterId: v.id,
    authorId: c.uid,
    kind,
    content: '',
    details: {},
    status: '已记录',
    occurredAt: new Date(),
  }
  switch (kind) {
    case 'ORDER':
      fields(b, 'content', 'item', 'urgent')
      if (b.item) lines.push(await resolveLine(c, '护理费', b.item))
      if (b.urgent) data.details = { 必要护理依据: str(b.urgent, 300) }
      check(
        v.care.some((a) => !a.completed),
        409,
        '当前没有未完成的护理分工，请先安排责任护士',
      )
      data.content = str(b.content, 1000)
      data.status = '待执行'
      break
    case 'EXAM': {
      fields(b, 'category', 'project', 'purpose', 'item')
      if (b.item) lines.push(await resolveLine(c, str(b.category) + '费', b.item))
      else check(!v.registrationId, 400, '请从收费项目库选择检查项目')
      check(b.category === '检查' || b.category === '检验')
      data.content = b.category + ' · ' + (lines[0]?.name ?? str(b.project, 150))
      data.details = { 申请目的: str(b.purpose, 500) }
      data.status = '已申请'
      break
    }
    case 'PRESCRIPTION': {
      fields(b, 'items', 'note')
      check(
        Array.isArray(b.items) && b.items.length > 0 && b.items.length <= 30,
        400,
        '处方需包含 1 至 30 项药品',
      )
      const items = await Promise.all(
        b.items.map(async (item, position) => {
          fields(item, 'medicine', 'directions', 'quantity', 'item', 'dose', 'frequency')
          const structured = item.dose !== undefined || item.frequency !== undefined
          const directions = structured
            ? '用法 ' +
              str(item.directions, 120) +
              '，用量 ' +
              str(item.dose, 80) +
              '，频次 ' +
              str(item.frequency, 80)
            : str(item.directions, 300)
          const quantity = ver(item.quantity)
          check(quantity <= 9999, 400, '药品数量无效')
          return {
            medicine: item.item
              ? (lines[position] = await resolveLine(c, '药品费', item.item, quantity)).name
              : str(item.medicine, 120),
            directions,
            quantity,
            position,
          }
        }),
      )
      check(
        (!v.registrationId && !lines.length) || Object.keys(lines).length === items.length,
        400,
        '请为所有药品选择有效价目',
      )
      data.medicines = { create: items }
      data.content = items.map((i) => i.medicine + ' × ' + i.quantity).join('、')
      data.details = { 备注: str(b.note ?? '', 500, true) }
      data.status = '已开具'
      break
    }
    case 'TASK':
      fields(b, 'content', 'plannedAt')
      data.assigneeId = c.uid
      data.content = str(b.content, 500)
      data.occurredAt = timestamp(b.plannedAt, true)
      data.status = '待执行'
      break
    case 'VITAL': {
      fields(
        b,
        'temperature',
        'pulse',
        'respiration',
        'systolic',
        'diastolic',
        'measuredAt',
        'glucose',
        'weight',
        'heartRate',
      )
      const temp = measure(b, 'temperature'),
        pulse = measure(b, 'pulse', true)
      const details: Record<string, number | string> = { '体温（℃）': temp, '脉搏（次/分）': pulse }
      if (b.respiration !== undefined) details['呼吸（次/分）'] = measure(b, 'respiration', true)
      if (b.systolic !== undefined || b.diastolic !== undefined) {
        details['收缩压（毫米汞柱）'] = measure(b, 'systolic', true)
        details['舒张压（毫米汞柱）'] = measure(b, 'diastolic', true)
      }
      if (b.glucose !== undefined) details['血糖（毫摩尔/升）'] = measure(b, 'glucose')
      if (b.weight !== undefined) details['体重（千克）'] = measure(b, 'weight')
      if (b.heartRate !== undefined) details['心率（次/分）'] = measure(b, 'heartRate', true)
      details['来源'] = '医护录入'
      data.occurredAt = timestamp(b.measuredAt)
      data.content = '体温 ' + temp + ' ℃ · 脉搏 ' + pulse + ' 次/分'
      data.details = details
      break
    }
    case 'STATUS':
      fields(b, 'state')
      data.content = str(b.state, 800)
      break
    case 'NURSING':
      fields(b, 'state', 'measures', 'outcome')
      data.content = str(b.measures, 800)
      data.details = { 患者状态: str(b.state, 500), 护理结果: str(b.outcome, 800) }
      break
    case 'INCIDENT':
      fields(b, 'description', 'response', 'occurredAt')
      data.content = str(b.description, 800)
      data.details = { 处理情况: str(b.response, 800) }
      data.occurredAt = timestamp(b.occurredAt)
      break
    case 'HANDOVER': {
      fields(b, 'recipient', 'state', 'pending')
      const receiver = await c.tx.membership.findFirst({
        where: {
          ...valid(),
          departmentId: c.departmentId,
          userId: { not: c.uid },
          user: { login: str(b.recipient, 10), active: true, role: 'NURSE' },
        },
        select: { userId: true },
      })
      check(receiver, 409, '请选择同科室有效任职的其他护士')
      data.assigneeId = receiver.userId
      data.content = str(b.state, 500)
      data.details = { 未完成事项: str(b.pending, 1000) }
      data.status = '已交接'
      await moveCare(c.tx, c.departmentId, [v.id], c.uid, receiver.userId)
      break
    }
  }
  const row = await c.tx.clinicalEntry.create({ data })
  await billEntry(c, row.id, v.patientId, lines)
  return { id: row.id, status: row.status, version: row.version }
}

export async function entry(c: Context, kind: ClinicalKind, id: string) {
  check(
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id),
    404,
    '无权访问该数据或记录不存在',
  )
  return found(
    await c.tx.clinicalEntry.findFirst({
      where: { id, kind, encounter: scope(c), ...(kind === 'TASK' ? { assigneeId: c.uid } : {}) },
      select: {
        id: true,
        version: true,
        status: true,
        createdAt: true,
        occurredAt: true,
        authorId: true,
        details: true,
        bill: { select: { status: true } },
        encounter: {
          select: {
            number: true,
            care: { where: { nurseId: c.uid, active: true, completed: false } },
          },
        },
      },
    }),
  )
}
type Entry = Awaited<ReturnType<typeof entry>>

export async function cancel(c: Context, row: Entry, kind: ClinicalKind, b: Body) {
  fields(b, 'expectedVersion', 'reason')
  check(row.authorId === c.uid, 403, '仅开具人可以撤销')
  const [current, status] =
    kind === 'ORDER'
      ? ['待执行', '已停止']
      : kind === 'EXAM'
        ? ['已申请', '已撤销']
        : ['已开具', '已作废']
  const reason = str(b.reason, 500)
  const result = await c.tx.clinicalEntry.updateMany({
    where: { id: row.id, version: ver(b.expectedVersion), status: current },
    data: { status, result: reason, finishedAt: new Date(), version: { increment: 1 } },
  })
  changed(result.count)
  if (row.bill) {
    check(['待缴费', '已缴费', '免缴'].includes(row.bill.status), 409, '账单状态已变更')
    await c.tx.bill.update({
      where: { entryId: row.id, status: row.bill.status },
      data: { status: row.bill.status === '已缴费' ? '待退款' : '已关闭' },
    })
  }
  return { id: row.id, version: row.version + 1, status }
}

export async function execute(c: Context, row: Entry, b: Body) {
  fields(b, 'expectedVersion', 'executionUnitId', 'encounter', 'performedAt', 'result', 'exception')
  check(row.encounter.care.length, 409, '护理分工已结束')
  check(
    !row.bill ||
      ['已缴费', '免缴'].includes(row.bill.status) ||
      (row.bill.status === '待缴费' && !!(row.details as Record<string, unknown>).必要护理依据),
    409,
    '常规计费护理项目需先缴费',
  )
  check(
    row.encounter.number === b.encounter && b.executionUnitId === row.id,
    409,
    '患者或医嘱不匹配，请重新核对',
  )
  const performedAt = timestamp(b.performedAt)
  check(
    +performedAt >= Math.floor(+row.createdAt / 60000) * 60000,
    400,
    '执行时间不能早于医嘱开具时间',
  )
  const result = str(b.result, 800),
    exception = str(b.exception ?? '', 800, true)
  const status = exception ? '执行异常' : '已执行'
  const update = await c.tx.clinicalEntry.updateMany({
    where: { id: row.id, version: ver(b.expectedVersion), status: '待执行' },
    data: { status, finishedAt: performedAt, version: { increment: 1 } },
  })
  check(update.count === 1, 409, '医嘱状态已变更，请刷新后重新核对')
  await c.tx.orderExecution.create({
    data: { orderId: row.id, nurseId: c.uid, performedAt, result, exception },
  })
  return { id: row.id, version: row.version + 1, status }
}
export async function updateTask(c: Context, row: Entry, b: Body) {
  check(row.encounter.care.length, 409, '护理分工已结束')
  check(b.action === 'start' || b.action === 'finish')
  const finish = b.action === 'finish'
  fields(b, 'action', 'expectedVersion', ...(finish ? ['result', 'performedAt'] : []))
  const status = finish ? '已完成' : '进行中'
  const finishedAt = finish ? timestamp(b.performedAt) : null
  if (finishedAt)
    check(
      +finishedAt >= Math.floor(+row.createdAt / 60000) * 60000,
      400,
      '完成时间不能早于任务创建时间',
    )
  const update = await c.tx.clinicalEntry.updateMany({
    where: {
      id: row.id,
      version: ver(b.expectedVersion),
      assigneeId: c.uid,
      status: { in: finish ? ['待执行', '进行中'] : ['待执行'] },
    },
    data: {
      status,
      result: finish ? str(b.result, 800) : null,
      finishedAt,
      version: { increment: 1 },
    },
  })
  changed(update.count)
  return { id: row.id, version: row.version + 1, status }
}

export async function listEntries(c: Context, kind: ClinicalKind, q: Body) {
  fields(q, 'keyword', 'day', 'encounter', 'status', 'page', 'pageSize')
  const keyword = str(q.keyword ?? '', 60, true)
  const day = q.day ? date(q.day) : ''
  const status = str(q.status ?? '', 20, true)
  const { page, pageSize, take, skip } = pagination(q)
  const encounter = { ...scope(c), ...(q.encounter ? { number: str(q.encounter, 50) } : {}) }
  const base: Prisma.ClinicalEntryWhereInput = {
    kind,
    encounter,
    ...(kind === 'TASK' ? { assigneeId: c.uid } : {}),
    ...(day ? { occurredAt: { gte: midnight(day), lt: new Date(+midnight(day) + 86400000) } } : {}),
    ...(keyword
      ? {
          OR: [
            { content: { contains: keyword } },
            { encounter: { number: { contains: keyword } } },
            { encounter: { patient: { name: { contains: keyword } } } },
          ],
        }
      : {}),
  }
  const where = { ...base, status: status || undefined }
  const total = await c.tx.clinicalEntry.count({ where })
  const counts =
    kind === 'TASK'
      ? await c.tx.clinicalEntry.groupBy({ by: ['status'], where: base, _count: true })
      : []
  const rows = await c.tx.clinicalEntry.findMany({
    where,
    take,
    skip,
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    include: {
      encounter: {
        select: {
          number: true,
          patient: { select: { name: true, number: true, sex: true, age: true } },
        },
      },
      author: person,
      assignee: person,
      bill: { select: { status: true, amount: true, lines: true, number: true } },
      execution: { include: { nurse: person } },
      medicines: {
        orderBy: { position: 'asc' },
        select: { medicine: true, quantity: true, directions: true },
      },
    },
  })
  const files =
    kind === 'EXAM' && c.role === 'DOCTOR'
      ? await c.tx.release.findMany({
          where: {
            authorId: c.uid,
            activeKey: { in: rows.map((r) => r.id) },
            withdrawnAt: null,
            attachment: { isNot: null },
          },
          select: { source: true },
        })
      : []
  return {
    page,
    pageSize,
    total,
    counts: Object.fromEntries(counts.map((g) => [g.status, g._count])),
    items: rows.map((r) => ({
      id: r.id,
      hasFile: files.some((f) => f.source === r.id),
      patient: r.encounter.number,
      name: r.encounter.patient.name,
      patientNo: r.encounter.patient.number,
      age: r.encounter.patient.age,
      sex: r.encounter.patient.sex,
      content: r.content,
      bill: r.bill,
      pickup:
        r.kind === 'PRESCRIPTION'
          ? ['已作废', '已取药'].includes(r.status)
            ? r.status
            : r.bill
              ? ['免缴', '已缴费'].includes(r.bill.status)
                ? '待取药'
                : r.bill.status
              : '未关联药房'
          : undefined,
      details: r.details,
      version: r.version,
      status: r.status,
      createdAt: r.createdAt,
      time: r.occurredAt,
      finishedAt: r.finishedAt,
      author: r.author.name,
      assignee: r.assignee?.name,
      medicines: r.medicines,
      result: r.execution?.result ?? r.result,
      executor: r.execution?.nurse.name,
      exception: r.execution?.exception,
    })),
  }
}
