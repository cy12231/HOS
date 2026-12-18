import type { Prisma } from '@prisma/client'
import { check, date, fields, str, type Context } from './access'
import { pagination } from './queries'
import { midnight } from './database'

export async function audits(c: Context, q: Record<string, unknown>) {
  check(c.role === 'SUPER_ADMIN', 403)
  fields(
    q,
    'page',
    'pageSize',
    'keyword',
    'dept',
    'kind',
    'action',
    'target',
    'result',
    'from',
    'to',
    'requestId',
  )
  const { page, pageSize, take, skip } = pagination(q)
  const term = (k: string) => str(q[k] ?? '', 100, true)
  const keyword = term('keyword'),
    result = term('result'),
    kind = term('kind')
  check(['', '登录'].includes(kind) && ['', '成功', '失败'].includes(result))
  const gte = q.from ? midnight(date(q.from)) : undefined
  const lt = q.to ? new Date(+midnight(date(q.to)) + 86400000) : undefined
  check(!gte || !lt || gte < lt, 400, '请核对起止日期')
  const actors = keyword
    ? await c.tx.user.findMany({ where: { name: { contains: keyword } }, select: { login: true } })
    : []
  const where: Prisma.AuditWhereInput = {
    dept: term('dept') || undefined,
    requestId: term('requestId') || undefined,
    action: {
      in: kind ? ['登录系统', '患者登录'] : undefined,
      contains: term('action') || undefined,
    },
    target: term('target') ? { contains: term('target') } : undefined,
    time: { gte, lt },
    result: result === '失败' ? { not: '成功' } : result || undefined,
    OR: keyword
      ? [
          { actor: { contains: keyword } },
          { actor: { in: actors.map((x) => x.login) } },
          { target: { contains: keyword } },
          { action: { contains: keyword } },
          { requestId: keyword },
        ]
      : undefined,
  }
  const total = await c.tx.audit.count({ where })
  const items = await c.tx.audit.findMany({
    where,
    take,
    skip,
    orderBy: [{ time: 'desc' }, { id: 'desc' }],
  })
  return { items, total, page, pageSize }
}
