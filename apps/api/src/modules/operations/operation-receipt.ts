import type { Request } from 'express'
import { check, found, type Tx } from './access'
import { fingerprint } from './portal-key'
import { summary } from './portal-identity'

type ResultRef = { id: string; ticket?: string | null; status?: string }
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    )
  return value
}

// 身份、窗口与动作权限先由调用方复核。只保留业务引用，不能将患者表单放进回执。
export async function submitOnce(
  tx: Tx,
  req: Request,
  scope: string[],
  run: () => Promise<unknown>,
) {
  const token = req.get('idempotency-key')
  check(token && /^[a-zA-Z0-9_-]{8,100}$/.test(token), 400, '缺少有效的提交标识，请刷新后再试')
  const lookup = req.params.action === 'paymentResult'
  const action = lookup ? 'pay' : req.params.action
  const key = fingerprint('业务回执', JSON.stringify([...scope, action, token]))
  const hash = fingerprint('提交参数', JSON.stringify(canonical(req.body)))
  const old = await tx.clinicalReceipt.findUnique({ where: { key } })
  if (old) {
    check(old.fingerprint === hash, 409, '提交标识已被使用，请核对原操作')
    const ref = old.response as ResultRef
    if (action === 'create') {
      const p = found(
        await tx.patient.findFirst({ where: { hospitalId: scope[1], number: ref.id } }),
      )
      return { id: p.number, patient: summary(p), message: '已提交，返回原患者号' }
    }
    return ref
  }
  check(!lookup, 409, '暂未查到此笔付款回执，请刷新订单后核对')
  const result = (await run()) as ResultRef & { patient?: { number: string } }
  const id = result.id ?? result.patient?.number
  check(id, 409, '未能确认操作结果')
  const response = {
    id,
    ...(result.ticket ? { ticket: result.ticket } : {}),
    ...(result.status ? { status: result.status } : {}),
  }
  await tx.clinicalReceipt.create({ data: { key, fingerprint: hash, response } })
  return result
}
