import { randomUUID } from 'node:crypto'
import { check, found, ver, type Context } from './access'
export type Line = {
  code: string
  name: string
  unit: string
  quantity: number
  price: number
  version: number
}
export async function resolveLine(
  c: Context,
  kind: string,
  ref: unknown,
  quantity = 1,
): Promise<Line> {
  check(typeof ref === 'string' && ref.includes(':'), 400, '请选择有效收费项目')
  const [code, version] = ref.split(':')
  check(code && version)
  const item = found(await c.tx.chargeItem.findFirst({ where: { code, kind, active: true } }))
  check(item.version === ver(Number(version)), 409, '价目已更新，请刷新并重新核对')
  return {
    code,
    name: item.name,
    unit: item.unit,
    price: item.price,
    version: item.version,
    quantity,
  }
}
export async function billEntry(c: Context, entryId: string, patientId: string, lines: Line[]) {
  if (!lines.length) return
  const amount = lines.reduce((sum, i) => sum + i.price * i.quantity, 0)
  check(Number.isSafeInteger(amount) && amount <= 2147483647, 400, '金额超出范围')
  await c.tx.bill.create({
    data: {
      number: 'SF' + randomUUID().replaceAll('-', '').slice(0, 16),
      patientId,
      departmentId: c.departmentId,
      entryId,
      amount,
      lines,
      status: amount ? '待缴费' : '免缴',
    },
  })
}
