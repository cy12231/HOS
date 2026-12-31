import { createHash, randomUUID } from 'node:crypto'
import type { Request } from 'express'
import { auditFailed } from '../health/metrics'
import type { Tx } from '../operations/access'
import type { Scope } from './policy'

type Usage = {
  purpose: 'CHAT' | 'SEARCH' | 'LOOKUP' | 'PREVIEW' | 'DOWNLOAD' | 'EMBEDDING'
  result: 'HIT' | 'MISS' | 'CONFLICT' | 'STOPPED' | 'TIMEOUT' | 'FAILED' | 'SUCCESS'
  requestId?: string
  messageId?: string
  attempt?: number
  model?: string
  inputTokens?: number
  outputTokens?: number
  priceRevision?: string
  costMicros?: bigint
}

type Range = Pick<Scope, 'hospitalId' | 'departmentId'>
type Pending = { scope: Range; baseIds: string[]; start: number; usage: Omit<Usage, 'result'> }
const pending = new WeakMap<Request, Pending>()

// 仅在通过业务授权后登记。失败记录应在原事务回滚后单独写入。
export async function beginUsage(
  req: Request,
  tx: Tx,
  scope: Range,
  baseIds: string[],
  start: number,
  purpose: 'SEARCH' | 'CHAT' | 'LOOKUP',
  chat?: { id: string; key: string },
) {
  const usage: Omit<Usage, 'result'> = { purpose }
  if (chat) {
    const digest = createHash('sha256')
      .update(chat.id + '|' + chat.key)
      .digest('hex')
    const requestId = [
      digest.slice(0, 8),
      digest.slice(8, 12),
      digest.slice(12, 16),
      digest.slice(16, 20),
      digest.slice(20, 32),
    ].join('-')
    const last = await tx.knowledgeUsageEvent.findFirst({
      where: { requestId, purpose },
      orderBy: { attempt: 'desc' },
      select: { attempt: true },
    })
    usage.requestId = requestId
    usage.attempt = (last?.attempt ?? 0) + 1
  }
  pending.set(req, { scope, baseIds, start, usage })
  return usage
}

export async function failedUsage(req: Request, db: Tx, error: unknown) {
  const info = pending.get(req)
  if (!info) return
  pending.delete(req)
  const { name, code, status } = error as { name?: string; code?: string; status?: number }
  const timeout =
    name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'P2028' || status === 504
  await recordUsage(db, info.scope, info.baseIds, info.start, {
    ...info.usage,
    result: timeout ? 'TIMEOUT' : 'FAILED',
  }).catch(auditFailed)
}

// 仅使用内部请求标识。不记录问题、文档内容、业务上下文或个人标识。
export async function recordUsage(
  tx: Tx,
  s: Range,
  baseIds: string[],
  start: number,
  usage: Usage,
) {
  await tx.knowledgeUsageEvent.create({
    data: {
      hospitalId: s.hospitalId,
      departmentId: s.departmentId,
      baseIds,
      ...usage,
      requestId: usage.requestId ?? usage.messageId ?? randomUUID(),
      durationMs: Math.max(0, Date.now() - start),
    },
  })
}
