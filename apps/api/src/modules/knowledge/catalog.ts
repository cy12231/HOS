import type { KnowledgeType, Prisma } from '@prisma/client'
import type { Request } from 'express'
import { check, fields, found, str, type Tx } from '../operations/access'
import { capabilities, knowledgeEnabled, type Scope } from './policy'

export const templates: KnowledgeType[] = [
  'HOSPITAL',
  'DEPARTMENT',
  'MEDICAL',
  'NURSING',
  'BILLING',
  'PATIENT_SERVICE',
]
export function template(value: unknown) {
  check(templates.includes(value as KnowledgeType), 400, '请选择有效的知识库模板')
  return value as KnowledgeType
}
export function uuid(value: unknown) {
  check(
    typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value),
    400,
    '编号无效',
  )
  return value.toLowerCase()
}
export const normalize = (s: string) => s.trim().normalize('NFKC').toLowerCase()
export function requireEnabled() {
  check(knowledgeEnabled(), 404, '知识库暂未开放')
}
export function canManage(s: Scope) {
  return s.actions.includes('MANAGE') || s.actions.includes('GRANT')
}
function number(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback
  check(
    typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number(value) <= max,
    400,
    '分页参数无效',
  )
  return Number(value)
}
// 列表与总数共用数据范围，不能先分页再逐条去掉无权访问的库。
export function visible(
  s: Scope,
  manage: boolean,
  action: 'CONTRIBUTE' | 'READ' | 'ASK' | 'REVIEW' | 'PUBLISH' = 'READ',
): Prisma.KnowledgeBaseWhereInput {
  const tenant = { hospitalId: s.hospitalId }
  const dept = { department: { is: { active: true, hospitalId: s.hospitalId } } }
  const roleCode = s.role
  const scope: Prisma.KnowledgeBaseWhereInput =
    roleCode === 'SUPER_ADMIN' ? dept : { departmentId: s.departmentId, ...dept }
  const range: Prisma.KnowledgeBaseWhereInput = { ...tenant, OR: [{ departmentId: null }, scope] }
  const subject: Prisma.KnowledgePermissionWhereInput = roleCode
    ? {
        subjectType: 'STAFF',
        roleCode,
        OR: [{ departmentId: null }, { departmentId: s.departmentId }],
      }
    : { subjectType: 'PATIENT', roleCode: null, departmentId: null }
  if (manage) {
    check(canManage(s), 403, '无权管理知识库')
    return {
      ...(roleCode === 'SUPER_ADMIN' ? range : { ...tenant, ...scope }),
      AND: [
        {
          OR: s.actions
            .filter((a) => a === 'MANAGE' || a === 'GRANT')
            .map((action) => ({
              permissions: { none: { ...subject, action, effect: 'DENY' } },
            })),
        },
      ],
    }
  }
  if (!s.actions.includes(action)) return { id: { in: [] } }
  const rule = { ...subject, action }
  return {
    ...(roleCode === 'DEPARTMENT_DIRECTOR' && action === 'PUBLISH'
      ? { ...tenant, ...scope }
      : roleCode
        ? range
        : { ...tenant, type: 'PATIENT_SERVICE', departmentId: null }),
    active: true,
    permissions: { some: { ...rule, effect: 'ALLOW' }, none: { ...rule, effect: 'DENY' } },
  }
}
export function published(s: Scope, now = new Date()): Prisma.KnowledgeDocumentVersionWhereInput {
  return {
    processState: 'READY',
    reviewState: 'PUBLISHED',
    audience: s.role ? 'STAFF' : 'PATIENT',
    publishedAt: { lte: now },
    activeGeneration: { gt: 0 },
    AND: [
      { OR: [{ effectiveAt: null }, { effectiveAt: { lte: now } }] },
      { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    ],
  }
}
export function readable(s: Scope): Prisma.KnowledgeDocumentWhereInput {
  return { deletedAt: null, base: visible(s, false), current: { is: published(s) } }
}
const summary = {
  id: true,
  type: true,
  name: true,
  active: true,
  description: true,
  cover: true,
  departmentId: true,
  version: true,
  accessVersion: true,
  updatedAt: true,
  department: { select: { name: true } },
  tags: {
    where: { linked: { isNot: null } },
    select: { id: true, name: true },
    orderBy: { normalizedName: 'asc' },
  },
} satisfies Prisma.KnowledgeBaseSelect

export async function catalog(tx: Tx, s: Scope, req: Request) {
  requireEnabled()
  const q = req.query
  if (req.params.base !== undefined) {
    fields(q)
    const id = uuid(req.params.base)
    const { actions } = await capabilities(tx, s, id)
    check(
      actions.some((a) => a === 'READ' || a === 'MANAGE' || a === 'GRANT' || a === 'CONTRIBUTE'),
      404,
      '知识库不存在或无权访问',
    )
    const base = found(await tx.knowledgeBase.findUnique({ where: { id }, select: summary }))
    const categories = await tx.knowledgeCategory.findMany({
      where: { baseId: id },
      orderBy: [{ sort: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    })
    if (req.path.replace(/\/$/, '').endsWith('/taxonomy'))
      return { id, version: base.version, categories, tags: base.tags }
    const documentCount = actions.includes('READ')
      ? await tx.knowledgeDocument.count({ where: { baseId: id, ...readable(s) } })
      : 0
    return { ...base, actions, categories, documentCount }
  }
  fields(
    q,
    'q',
    'type',
    'categoryId',
    'tagId',
    'page',
    'pageSize',
    'manage',
    'ask',
    'active',
    'departmentId',
    'facets',
  )
  check(q.facets === undefined || q.facets === '1')
  check(q.manage === undefined || q.manage === '1')
  const manage = q.manage === '1'
  check(q.ask === undefined || (q.ask === '1' && !manage))
  // 问答的候选库必须同时允许阅读和提问，筛选、总数与分页共用此范围。
  const scope: Prisma.KnowledgeBaseWhereInput =
    q.ask === '1'
      ? { AND: [visible(s, false), visible(s, false, 'ASK')] }
      : !manage && s.actions.includes('CONTRIBUTE')
        ? { OR: [visible(s, false), visible(s, false, 'CONTRIBUTE')] }
        : visible(s, manage)
  const filters = [scope]
  if (q.active !== undefined) {
    check(manage && (q.active === '1' || q.active === '0'), 400, '仅管理视图可按状态筛选')
    filters.push({ active: q.active === '1' })
  }
  if (q.departmentId) filters.push({ departmentId: uuid(q.departmentId) })
  if (q.type) filters.push({ type: template(q.type) })
  if (q.categoryId) filters.push({ categories: { some: { id: uuid(q.categoryId) } } })
  if (q.tagId) filters.push({ tags: { some: { id: uuid(q.tagId), linked: { isNot: null } } } })
  const term = str(q.q ?? '', 80, true)
  if (term) {
    const contains = normalize(term).replace(/[\\%_]/g, '\\$&')
    filters.push({
      OR: [
        { normalizedName: { contains } },
        { categories: { some: { name: { contains: term.replace(/[\\%_]/g, '\\$&') } } } },
        { tags: { some: { normalizedName: { contains }, linked: { isNot: null } } } },
      ],
    })
  }
  const page = number(q.page, 1, 1000000),
    pageSize = number(q.pageSize, 12, 100)
  const where = { AND: filters }
  // 筛选选项与目录使用同一可见范围，不向读者返回未授权的库名。
  const facetOptions = {
    select: { id: true, name: true, base: { select: { name: true } } },
    orderBy: [{ name: 'asc' as const }, { id: 'asc' as const }],
    take: 100,
  }
  const facets =
    q.facets === '1'
      ? {
          categories: await tx.knowledgeCategory.findMany({
            ...facetOptions,
            where: { base: scope },
          }),
          tags: await tx.knowledgeTag.findMany({
            ...facetOptions,
            where: { base: scope, linked: { isNot: null } },
          }),
        }
      : undefined
  const total = await tx.knowledgeBase.count({ where })
  const rows = await tx.knowledgeBase.findMany({
    where,
    select: { ...summary, _count: { select: { documents: { where: readable(s) } } } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    skip: (page - 1) * pageSize,
    take: pageSize,
  })
  const departments = canManage(s)
    ? await tx.department.findMany({
        where: {
          hospitalId: s.hospitalId,
          active: true,
          ...(s.departmentId ? { id: s.departmentId } : {}),
        },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      })
    : []
  return {
    items: rows.map(({ _count, ...r }) => ({ ...r, documentCount: _count.documents })),
    total,
    page,
    pageSize,
    departments,
    facets,
    actions: s.actions,
    departmentId: s.departmentId,
    canManage: canManage(s),
  }
}
