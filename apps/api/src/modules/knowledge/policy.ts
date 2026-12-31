import type { KnowledgeAction, KnowledgePermission, RoleCode } from '@prisma/client'
import type { Context, Tx } from '../operations/access'
import { check } from '../operations/problem'
import { demo } from '../operations/database'

export const knowledgeEnabled = () =>
  process.env.KNOWLEDGE_ENABLED === '1' ||
  (process.env.KNOWLEDGE_ENABLED === undefined && process.env.NODE_ENV !== 'production')

const labels: Record<KnowledgeAction, string> = {
  MANAGE: '知识库管理',
  GRANT: '知识库授权',
  READ: '知识阅读',
  DOWNLOAD: '知识下载',
  CONTRIBUTE: '知识投稿',
  REVIEW: '知识审核',
  PUBLISH: '知识发布',
  ASK: '知识问答',
  STATS: '知识统计',
}
export function staffKnowledge(c: Pick<Context, 'role' | 'dept'>) {
  const pilot = process.env.KNOWLEDGE_PILOT_DEPARTMENTS?.trim()
  return (
    knowledgeEnabled() &&
    (!pilot ||
      c.role === 'SUPER_ADMIN' ||
      pilot
        .split(',')
        .map((code) => code.trim())
        .includes(c.dept))
  )
}
export function patientKnowledge() {
  const flag = process.env.KNOWLEDGE_PATIENT_ENABLED
  return (
    knowledgeEnabled() &&
    (flag === '1' || (flag === undefined && !process.env.KNOWLEDGE_PILOT_DEPARTMENTS?.trim()))
  )
}
export function requireQA() {
  check(process.env.KNOWLEDGE_QA_ENABLED !== '0', 503, '智能问答暂时关闭，仍可检索和阅读已授权文档')
}
export const reader: KnowledgeAction[] = ['READ', 'DOWNLOAD', 'ASK']
const clinical: KnowledgeAction[] = [...reader, 'CONTRIBUTE', 'REVIEW']
const manager: KnowledgeAction[] = [...clinical, 'MANAGE', 'GRANT', 'PUBLISH', 'STATS']
export const ceilings: Record<RoleCode, KnowledgeAction[]> = {
  SUPER_ADMIN: manager,
  DEPARTMENT_DIRECTOR: manager,
  DOCTOR: clinical,
  NURSE: clinical,
  CASHIER: [...reader, 'CONTRIBUTE'],
}
export function knowledgeOptions(role: RoleCode) {
  return ceilings[role].map((action) => labels[action])
}
export type Scope = {
  hospitalId: string
  departmentId: string | null
  role: RoleCode | null
  actions: KnowledgeAction[]
}
const management: KnowledgeAction[] = ['MANAGE', 'GRANT', 'STATS']

export async function staffScope(c: Context): Promise<Scope> {
  const departmentId = c.role === 'SUPER_ADMIN' ? null : c.departmentId
  let hospitalId: string
  if (departmentId === null) {
    // 现有超级管理员没有跨院选择器，多院场景禁止隐式选第一家。
    const hospitals = await c.tx.hospital.findMany({ select: { id: true }, take: 2 })
    check(hospitals.length === 1, 403, '请先明确管理医院')
    hospitalId = hospitals[0]!.id
  } else {
    const dept = await c.tx.department.findFirst({
      where: { id: departmentId, active: true },
      select: { hospitalId: true },
    })
    check(dept, 403, '当前科室不可用')
    hospitalId = dept.hospitalId
  }
  return {
    hospitalId,
    departmentId,
    role: c.role,
    actions: ceilings[c.role].filter((a) => c.can(labels[a])),
  }
}
export function patientScope(hospitalId: string): Scope {
  return { hospitalId, departmentId: null, role: null, actions: reader }
}
function matches(rule: KnowledgePermission, s: Scope) {
  if (!s.role) return rule.subjectType === 'PATIENT' && !rule.departmentId && !rule.roleCode
  return (
    rule.subjectType === 'STAFF' &&
    rule.roleCode === s.role &&
    (rule.departmentId === null || rule.departmentId === s.departmentId)
  )
}
function dependencies(actions: KnowledgeAction[]) {
  return actions.filter((a) => !['ASK', 'DOWNLOAD'].includes(a) || actions.includes('READ'))
}
// 全局返回角色上限。带 baseId 时才返回该库实际权限，正文还需另验发布版本。
export async function capabilities(tx: Tx, s: Scope, id?: unknown) {
  const actions = dependencies(s.actions)
  const state = { enabled: knowledgeEnabled(), searchMode: 'KEYWORD', externalAI: false }
  if (!state.enabled || (!s.role && !patientKnowledge()))
    return { ...state, enabled: false, actions: [], searchMode: 'OFF' }
  if (!demo && process.env.KNOWLEDGE_VECTOR_ENABLED === '1') {
    const [ext] = await tx.$queryRaw<
      { installed: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector') AS installed`
    if (ext?.installed) state.searchMode = 'VECTOR_CONFIGURED'
  }
  if (id === undefined) return { ...state, actions }
  check(
    typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id),
    400,
    '知识库编号无效',
  )
  const base = await tx.knowledgeBase.findFirst({
    where: {
      id,
      hospitalId: s.hospitalId,
      ...(s.role ? {} : { type: 'PATIENT_SERVICE', departmentId: null, active: true }),
    },
    include: { permissions: true, department: { select: { active: true, hospitalId: true } } },
  })
  const invisible = '知识库不存在或无权访问'
  check(
    base &&
      (!base.departmentId ||
        (base.department?.active && base.department.hospitalId === s.hospitalId)),
    404,
    invisible,
  )
  const admin = s.role === 'SUPER_ADMIN'
  const owns = admin || (s.role === 'DEPARTMENT_DIRECTOR' && s.departmentId === base.departmentId)
  check(!base.departmentId || admin || s.departmentId === base.departmentId, 404, invisible)
  const rules = base.permissions.filter((r) => matches(r, s))
  const allowed = dependencies(
    actions.filter((action) => {
      const applicable = rules.filter((r) => r.action === action)
      if (applicable.some((r) => r.effect === 'DENY')) return false
      if (management.includes(action)) return owns
      if (!base.active || (s.role === 'DEPARTMENT_DIRECTOR' && !owns && action === 'PUBLISH'))
        return false
      return applicable.some((r) => r.effect === 'ALLOW')
    }),
  )
  check(allowed.length, 404, invisible)
  return { ...state, baseId: id, accessVersion: base.accessVersion, actions: allowed }
}
