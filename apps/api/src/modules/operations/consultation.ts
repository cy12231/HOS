import { randomUUID } from 'node:crypto'
import { check, fields, found, str, ver, type Context } from './access'
import { visit } from './clinical'
import { resolveLine } from './billing'
import { uid, type Body } from './outpatient'

export async function consultationList(c: Context, number: string) {
  const v = await visit(c, number)
  const charges = await c.tx.consultationCharge.findMany({
    where: { encounterId: v.id },
    select: {
      id: true,
      reason: true,
      bill: { select: { number: true, amount: true, status: true, lines: true } },
    },
    orderBy: { createdAt: 'desc' },
  })
  return charges.map((row) => ({ id: row.id, reason: row.reason, ...row.bill }))
}

export async function confirmCharge(c: Context, b: Body) {
  const { tx } = c
  fields(b, 'number', 'item', 'quantity')
  const v = await visit(c, str(b.number))
  check(v.seen && !v.finishedAt, 409, '仅可在接诊中确认诊疗费')
  const quantity = ver(b.quantity)
  check(quantity <= 1000, 400, '请核对诊疗项目数量')
  const line = await resolveLine(c, '诊疗费', b.item, quantity)
  const amount = quantity * line.price
  check(Number.isSafeInteger(amount) && amount <= 2147483647, 400, '金额超出范围')
  const item = found(await tx.chargeItem.findUnique({ where: { code: line.code } }))
  const charge = await tx.consultationCharge.create({
    data: { authorId: c.uid, itemId: item.id, encounterId: v.id, quantity },
  })
  const bill = await tx.bill.create({
    data: {
      consultationId: charge.id,
      number: 'SF' + randomUUID().replaceAll('-', '').slice(0, 16),
      amount,
      departmentId: c.departmentId,
      patientId: v.patientId,
      status: amount ? '待缴费' : '免缴',
      lines: [line],
    },
  })
  await tx.patientEvent.create({
    data: {
      actor: c.login,
      patientId: v.patientId,
      kind: '缴费',
      message: bill.number + ' · 诊疗费' + bill.status,
    },
  })
  return { id: charge.id, status: bill.status }
}

export async function cancelCharge(c: Context, b: Body) {
  fields(b, 'number', 'id', 'reason')
  const v = await visit(c, str(b.number))
  const charge = found(
    await c.tx.consultationCharge.findFirst({
      where: { encounterId: v.id, authorId: c.uid, id: uid(b.id) },
      include: { bill: true },
    }),
  )
  const bill = found(charge.bill)
  check(
    !charge.cancelledAt && ['待缴费', '免缴', '已缴费'].includes(bill.status),
    409,
    '诊疗费状态已变更',
  )
  const status = bill.status === '已缴费' ? '待退款' : '已关闭'
  await c.tx.consultationCharge.update({
    where: { id: charge.id, cancelledAt: null },
    data: { cancelledAt: new Date(), reason: str(b.reason, 180) },
  })
  await c.tx.bill.update({ where: { id: bill.id, status: bill.status }, data: { status } })
  await c.tx.patientEvent.create({
    data: {
      actor: c.login,
      patientId: v.patientId,
      kind: '缴费',
      message: bill.number + ' · 诊疗费已撤销，订单' + status,
    },
  })
  return { id: charge.id, status }
}
