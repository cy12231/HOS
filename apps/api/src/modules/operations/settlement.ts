import { maskedName } from './privacy'
import { check, fields, found, str, date, digest, type Tx } from './access'
import { demo, localDay } from './database'
import { uid, type Body } from './outpatient'
import { serial } from './identifiers'
import { arrive } from './registration'
import {
  claimFor,
  clearClaim,
  ensureOpen,
  online,
  scope,
  shiftSelect,
  type Desk,
} from './window-billing'
import { pagination } from './queries'
import type { Bill, Prisma } from '@prisma/client'
type Line = { name: string; price: number; quantity: number; unit: string }
export const lines = (bill: Pick<Bill, 'lines'>) => bill.lines as Line[]
const cutoff = () => new Date(Date.now() - 15 * 60000)
const claimed = (b: Bill, d: Desk) =>
  b.claimedBy === d.actor &&
  b.claimedWindow === d.windowId &&
  b.claimScheduleId === (d.scheduleId ?? null) &&
  !!b.claimedAt &&
  b.claimedAt > cutoff()
export async function bills(tx: Tx, patientId: string, d: Desk) {
  const rows = await tx.bill.findMany({
    where: { patientId },
    orderBy: { createdAt: 'desc' },
    include: {
      department: true,
      registration: true,
      consultation: { select: { encounter: { select: { number: true } } } },
      entry: { select: { encounter: { select: { number: true } } } },
      refunds: true,
    },
  })
  return rows.map((b) => ({
    id: b.id,
    number: b.number,
    dept: b.department.name,
    ref: b.registration?.number ?? b.entry?.encounter.number ?? b.consultation?.encounter.number,
    lines: lines(b),
    amount: b.amount,
    status: b.status,
    claimed: claimed(b, d),
    refunds: b.refunds.map((r) => ({ status: r.status, amount: r.amount })),
    remaining: remaining(b),
  }))
}
export async function collect(tx: Tx, patientId: string, d: Desk, action: string, b: Body) {
  const bill = found(
    await tx.bill.findFirst({
      where: { id: uid(b.id), patientId },
      include: { registration: { include: { slot: true } }, entry: { select: { kind: true } } },
    }),
  )
  const r = bill.registration
  check(
    bill.status === '待缴费' &&
      bill.amount > 0 &&
      (!r ||
        (r.activeKey &&
          r.status === '待缴费' &&
          r.expiresAt > new Date() &&
          ['已发布', '暂停'].includes(r.slot.status))),
    409,
    '订单已处理或失效，请刷新',
  )
  if (action === 'release' || action === 'claim') {
    fields(b, 'id')
    check(
      d !== online &&
        (claimed(bill, d) ||
          (action === 'claim' && (!bill.claimedAt || bill.claimedAt <= cutoff()))),
      409,
      '请核对认领人或等待认领过期',
    )
    await tx.bill.update({
      where: { id: bill.id, status: '待缴费' },
      data: action === 'claim' ? await claimFor(tx, d) : clearClaim,
    })
    return { id: bill.number }
  }
  fields(b, 'id', 'channel', 'amount')
  const channel = str(b.channel)
  check(
    ['微信', '支付宝', '银行卡', ...(d === online ? [] : ['现金'])].includes(channel) &&
      bill.amount === b.amount,
    409,
    '请核对渠道和应收金额',
  )
  check(d === online || claimed(bill, d), 409, '请先认领该订单')
  await ensureOpen(tx, d)
  await tx.bill.update({
    where: { id: bill.id, status: '待缴费' },
    data: {
      status: '已缴费',
      ...clearClaim,
    },
  })
  const ticket = serial('PJ')
  await tx.payment.create({
    data: {
      ...d,
      billId: bill.id,
      day: localDay(),
      kind: '收费',
      amount: bill.amount,
      channel,
      ticket,
    },
  })
  if (r) {
    await tx.registration.update({
      where: { id: r.id, status: '待缴费' },
      data: { status: '待就诊' },
    })
    if (d !== online) await arrive(tx, r.slot, r.id, r.number)
  }
  await tx.patientEvent.create({
    data: {
      actor: d.actor,
      patientId,
      kind: '缴费',
      message: bill.number + ' 已模拟缴费' + (bill.amount / 100).toFixed(2) + '元',
    },
  })
  if (bill.entry?.kind === 'PRESCRIPTION')
    await tx.patientEvent.create({
      data: {
        actor: d.actor,
        patientId,
        kind: '取药',
        message: '药品费用已结清，请到门诊药房核验取药。',
      },
    })
  return { id: bill.number, ticket }
}
type Allocation = { quantities: unknown; status: string }
function remaining(b: Bill & { refunds: Allocation[] }) {
  const approved = (b.verifiedReturn as { quantities: number[] } | null)?.quantities
  return lines(b).map(
    (l, i) =>
      (approved ? Math.min(l.quantity, approved[i] ?? 0) : l.quantity) -
      b.refunds.reduce(
        (n, r) =>
          n + (['已退款', '待审核'].includes(r.status) ? Number((r.quantities as number[])[i]) : 0),
        0,
      ),
  )
}
export async function requestRefund(tx: Tx, patientId: string, d: Desk, b: Body) {
  fields(b, 'id', 'reason', 'quantities')
  const bill = found(
    await tx.bill.findFirst({
      where: { id: uid(b.id), patientId },
      include: { refunds: true, registration: true, entry: true, consultation: true },
    }),
  )
  check(
    bill.status === '待退款' &&
      (bill.registration?.status === '已取消' ||
        bill.consultation?.cancelledAt ||
        (bill.entry && bill.verifiedReturn) ||
        ['已停止', '已撤销', '已作废'].includes(bill.entry?.status ?? '')),
    409,
    '须先退号或由医护核验并停止、撤销或作废项目，已执行项目不可直接退款',
  )
  check(!bill.refunds.some((x) => x.status === '待审核'), 409, '已有待审核申请')
  const quantities = b.quantities,
    left = remaining(bill)
  check(
    Array.isArray(quantities) &&
      quantities.length === left.length &&
      quantities.every((q, i) => Number.isSafeInteger(q) && q >= 0 && q <= left[i]!),
    400,
    '请核对可退数量',
  )
  const amount = lines(bill).reduce((n, l, i) => n + l.price * quantities[i], 0)
  check(amount > 0, 400, '请选择退费项目和数量')
  const reason = str(b.reason, 180)
  const pending = bill.refunds.find((r) => r.status === '待核验')
  if (pending) {
    check(bill.registration && pending.amount === amount, 409, '请核对退号申请与原挂号费')
    return tx.refund.update({
      where: { id: pending.id, status: '待核验' },
      data: {
        ...scope(d),
        requestScheduleId: d.scheduleId ?? null,
        status: '待审核',
        reason: pending.reason + ' · ' + reason,
      },
      select: { id: true },
    })
  }
  return tx.refund.create({
    data: {
      ...scope(d),
      requestScheduleId: d.scheduleId,
      billId: bill.id,
      amount,
      quantities,
      reason,
    },
    select: { id: true },
  })
}
export async function reviewRefund(tx: Tx, d: Desk, b: Body) {
  fields(b, 'id', 'approve')
  const r = found(
    await tx.refund.findFirst({
      where: { id: uid(b.id), windowId: d.windowId, status: '待审核' },
      include: { bill: { include: { payments: true, refunds: true } } },
    }),
  )
  check(r.actor !== d.actor && typeof b.approve === 'boolean', 403, '申请人不得复核本人申请')
  const pay = found(r.bill.payments.find((p) => p.kind === '收费')),
    left =
      pay.amount -
      r.bill.payments.filter((p) => p.kind === '退款').reduce((n, p) => n + p.amount, 0)
  check(r.bill.status === '待退款' && left >= r.amount, 409, '请核对原收费单')
  const ticket = b.approve ? serial('TK') : null,
    status = b.approve ? '已退款' : '已驳回'
  await tx.refund.update({
    where: { id: r.id, status: '待审核' },
    data: { reviewer: d.actor, reviewScheduleId: d.scheduleId, status, ticket },
  })
  if (ticket) {
    const desk = pay.windowId === online.windowId ? online : d
    await ensureOpen(tx, desk)
    await tx.payment.create({
      data: {
        ...desk,
        billId: r.billId,
        day: localDay(),
        kind: '退款',
        amount: r.amount,
        channel: pay.channel,
        ticket,
      },
    })
    if (
      left === r.amount ||
      remaining(r.bill).every((qty, i) => qty * lines(r.bill)[i]!.price === 0)
    )
      await tx.bill.update({
        where: { id: r.billId },
        data: { status: left === r.amount ? '已退款' : '部分退费' },
      })
  }
  await tx.patientEvent.create({
    data: {
      patientId: r.bill.patientId,
      actor: d.actor,
      kind: '退费',
      message: r.bill.number + ' 模拟退费申请' + status,
    },
  })
  return { id: r.id, ticket }
}
type Owner = Desk | string
function owned(owner: Owner) {
  return typeof owner === 'string' ? { bill: { patientId: owner } } : scope(owner)
}

export async function receiptPage(tx: Tx, d: Desk, b: Body) {
  fields(b, 'keyword', 'day', 'channel', 'status', 'page', 'pageSize')
  if (!Object.keys(b).length) return { payments: await receipts(tx, d) }
  const { skip, take, page } = pagination(b)
  const q = str(b.keyword ?? '', 80, true)
  // 兼容历史小写单号。SQLite 的 LIKE 对 ASCII 已忽略大小写。
  const match = demo ? { contains: q } : { contains: q, mode: 'insensitive' as const }
  const status = str(b.status ?? '', 16, true)
  check(['', '有效', '已全退', '部分退费', '已退款'].includes(status))
  const criteria: Prisma.PaymentWhereInput = {
    day: b.day ? date(b.day) : undefined,
    channel: b.channel ? str(b.channel, 30) : undefined,
    kind: status ? (status === '已退款' ? '退款' : '收费') : undefined,
    bill:
      status === '有效'
        ? { payments: { none: { kind: '退款' } } }
        : status === '部分退费'
          ? { status: { not: '已退款' }, payments: { some: { kind: '退款' } } }
          : status === '已全退'
            ? { status: '已退款' }
            : undefined,
    OR: q
      ? [{ ticket: match }, { bill: { number: match } }, { bill: { patient: { number: match } } }]
      : undefined,
  }
  const payments = await receipts(tx, d, { criteria, skip, take })
  const total =
    payments.length < take && (payments.length || page === 1)
      ? skip + payments.length
      : await tx.payment.count({ where: { ...criteria, ...scope(d) } })
  return { page, total, payments }
}
export async function receipts(
  tx: Tx,
  owner: Owner,
  options?: { criteria: Prisma.PaymentWhereInput; skip: number; take: number },
) {
  const rows = await tx.payment.findMany({
    where: { ...options?.criteria, ...owned(owner) },
    skip: options?.skip,
    take: options?.take,
    orderBy: [{ time: 'desc' }, { id: 'desc' }],
    include: {
      prints: { select: { time: true } },
      schedule: typeof owner !== 'string' && shiftSelect,
      bill: {
        select: {
          number: true,
          amount: true,
          lines: true,
          department: { select: { name: true } },
          patient: { select: { name: true, number: true } },
          payments: { select: { ticket: true, kind: true, amount: true } },
          refunds: { select: { ticket: true, quantities: true } },
        },
      },
    },
  })
  return rows.map((p) => {
    const { bill } = p,
      refund = bill.refunds.find((r) => r.ticket === p.ticket)
    const returned = bill.payments
      .filter((x) => x.kind === '退款')
      .reduce((n, x) => n + x.amount, 0)
    return {
      id: p.id,
      day: p.day,
      actor: p.actor,
      window: p.windowName,
      ...(typeof owner !== 'string' && p.schedule ? { shift: p.schedule } : {}),
      kind: p.kind,
      amount: p.amount,
      channel: p.channel,
      ticket: p.ticket,
      time: p.time,
      prints: p.prints.map((x) => x.time),
      name: maskedName(bill.patient.name),
      patientNo: bill.patient.number,
      number: bill.number,
      dept: bill.department.name,
      original: refund ? bill.payments.find((r) => r.kind === '收费')?.ticket : null,
      status: refund
        ? '已退款'
        : returned === bill.amount
          ? '已全退'
          : returned
            ? '部分退费'
            : '有效',
      lines: lines(bill)
        .map((l, i) => ({
          ...l,
          quantity: refund ? (refund.quantities as number[])[i] : l.quantity,
        }))
        .filter((l) => l.quantity),
    }
  })
}
export async function printReceipt(tx: Tx, owner: Owner, b: Body) {
  const p = found(
    await tx.payment.findFirst({
      where: { ...owned(owner), id: uid(b.id) },
      include: { _count: { select: { prints: true } } },
    }),
  )
  await tx.printLog.create({
    data: {
      paymentId: p.id,
      actor: typeof owner === 'string' ? '患者本人' : owner.actor,
      scheduleId: typeof owner === 'string' ? undefined : owner.scheduleId,
    },
  })
  return { id: p.ticket, reprint: p._count.prints > 0 }
}
export async function pending(tx: Tx, d: Desk) {
  const list = await tx.bill.findMany({
    where: {
      claimedBy: d.actor,
      claimedWindow: d.windowId,
      claimScheduleId: d.scheduleId,
      claimedAt: { gt: cutoff() },
      status: '待缴费',
      OR: [{ registrationId: null }, { registration: { expiresAt: { gt: new Date() } } }],
    },
    include: {
      patient: { select: { name: true, number: true } },
      department: true,
      registration: true,
      consultation: { select: { encounter: { select: { number: true } } } },
      entry: { select: { encounter: { select: { number: true } } } },
    },
    orderBy: { createdAt: 'asc' },
  })
  return list.map((b) => ({
    name: maskedName(b.patient.name),
    number: b.patient.number,
    dept: b.department.name,
    ref: b.registration?.number ?? b.entry?.encounter.number ?? b.consultation?.encounter.number,
    amount: b.amount,
    item: lines(b)
      .map((l) => l.name)
      .join('、'),
  }))
}
export async function closeDay(tx: Tx, d: Desk, b: Body) {
  fields(b, 'day', 'cash', 'stamp')
  const day = date(b.day)
  check(day <= localDay())
  const events = await tx.payment.findMany({ where: { ...scope(d), day }, orderBy: { id: 'asc' } })
  const stamp = digest(events.map((p) => p.ticket).join(','))
  const net = events.reduce((n, p) => n + (p.kind === '收费' ? p.amount : -p.amount), 0)
  const cash = events
    .filter((p) => p.channel === '现金')
    .reduce((n, p) => n + (p.kind === '收费' ? p.amount : -p.amount), 0)
  check(
    events.length && cash === b.cash && stamp === b.stamp,
    409,
    '账目变化、现金差异或无流水，请重新核对',
  )
  check(
    !(await pending(tx, d)).length &&
      !(await tx.refund.count({ where: { ...scope(d), status: '待审核' } })),
    409,
    '请先释放待收订单或处理待审核退费',
  )
  const snapshot = {
    cash,
    stamp,
    events: events.map(({ day, amount, channel, kind, ticket }) => ({
      day,
      amount,
      channel,
      kind,
      ticket,
    })),
  }
  return tx.closing.create({ data: { ...d, day, net, snapshot }, select: { id: true } })
}
