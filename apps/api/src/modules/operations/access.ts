import { auditFailed } from '../health/metrics'
import { knowledgeOptions } from '../knowledge/policy'
import { failedUsage } from '../knowledge/usage'
import { Inject, Injectable } from '@nestjs/common'
import { Prisma, type RoleCode } from '@prisma/client'
import type { Request, Response } from 'express'
import { randomBytes, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Database, demo, hashPassword, matches, midnight } from './database'
import {
  needsPasswordUpgrade,
  validPassword,
  passwordError,
} from '../../../../../packages/contracts/password.cjs'

export type Tx = Prisma.TransactionClient
export const pages: Record<RoleCode, string[]> = {
  SUPER_ADMIN: [
    '系统概览',
    '医院管理',
    '科室管理',
    '科室排班',
    '用户管理',
    '患者管理',
    '收费项目',
    '收费窗口',
    '财务监管',
    '角色权限',
    '系统参数',
    '操作日志',
    '运行监控',
  ],
  DEPARTMENT_DIRECTOR: [
    '科室概览',
    '科室人员',
    '科室排班',
    '门诊出诊',
    '号源管理',
    '科室患者',
    '业务监管',
    '运营统计',
  ],
  DOCTOR: [
    '接诊工作台',
    '我的出诊',
    '患者档案',
    '电子病历',
    '诊断管理',
    '医嘱管理',
    '检查检验',
    '处方管理',
  ],
  CASHIER: [
    '收费工作台',
    '患者查档',
    '新增患者',
    '账号激活',
    '挂号管理',
    '门诊收费',
    '收费记录',
    '退费申请',
    '退费确认',
    '票据管理',
    '日结对账',
  ],
  NURSE: [
    '护理工作台',
    '患者报到',
    '候诊管理',
    '护理患者',
    '护理任务',
    '生命体征',
    '医嘱执行',
    '护理记录',
    '交接班',
  ],
}
// 功能授权独立于已上线的导航，禁止通过角色策略授予其他岗位的操作。
export const windowPermissions: Partial<Record<RoleCode, string[]>> = {
  SUPER_ADMIN: [
    '收费窗口排班',
    '班次设置',
    '发布排班',
    '在岗监管',
    '调班审批',
    '交接班记录',
    '异常交班审批',
    '窗口运营统计',
    '窗口异常监管',
  ],
  DEPARTMENT_DIRECTOR: ['本科室窗口排班'],
  CASHIER: ['我的排班', '上下班签到', '调班申请', '交接班管理', '班结'],
}
export { Problem, check } from './problem'
export function databaseProblem(error: unknown) {
  const issue = error as { code?: string; errorCode?: string; name?: string }
  const code = issue?.code ?? issue?.errorCode
  if (code === 'P1000' || code === 'P1010')
    return new Problem('数据库账号认证失败，请核对本机连接配置和原数据卷的密码。', 503)
  if (code === 'P2021' || code === 'P2022' || code === 'P1003')
    return new Problem('数据库尚未完成初始化，请在项目目录运行 npm run setup。', 503)
  if (
    ['P1001', 'P1002', 'P1017', 'P2024'].includes(code ?? '') ||
    issue?.name === 'PrismaClientInitializationError'
  ) {
    return new Problem(
      demo
        ? '演示库未就绪，请重新运行 npm run dev:demo。'
        : '无法连接 PostgreSQL，请检查 Docker Desktop 并在项目目录运行 npm run doctor。',
      503,
    )
  }
}
export function fields(obj: unknown, ...keys: string[]): asserts obj is Record<string, unknown> {
  check(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((k) => keys.includes(k)),
  )
}
export function str(value: unknown, max = 90, optional = false) {
  check(
    typeof value === 'string' &&
      value.trim().length <= max &&
      (optional || value.trim().length > 0),
  )
  return value.trim()
}
export function flag(v: unknown) {
  check(typeof v === 'boolean')
  return v
}
export function ver(v: unknown) {
  check(typeof v === 'number' && Number.isSafeInteger(v) && v > 0)
  return v
}
export function date(v: unknown) {
  const d = str(v, 10)
  check(
    /^20\d\d-\d\d-\d\d$/.test(d) &&
      Number.isFinite(+midnight(d)) &&
      new Date(d).toISOString().slice(0, 10) === d,
    400,
    '日期无效',
  )
  return d
}
export function valid(at = new Date(), end = at): Prisma.MembershipWhereInput {
  return {
    granted: true,
    active: true,
    validFrom: { lte: at },
    OR: [{ validUntil: null }, { validUntil: { gt: end } }],
    department: { active: true },
    user: { active: true },
  }
}
export function found<T>(v: T | null | undefined): T {
  check(v, 404, '无权访问该数据或记录不存在')
  return v
}
export function changed(n: number) {
  check(n === 1, 409, '数据已变更，请刷新后重试')
}
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const cookie = (req: Request) =>
  req.headers.cookie
    ?.split(/;\s*/)
    .find((v) => v.startsWith('hos_session='))
    ?.slice(12) ?? ''
export const csrf = (token: string) => digest('hos-csrf:' + token)
export function origin(req: Request) {
  const value = req.get('origin')
  const expected = process.env.HOS_WEB_ORIGIN
  check(
    value &&
      (expected ? value === expected : /^http:\/\/(localhost|127\.0\.0\.1):3000$/.test(value)),
    403,
    '请求来源无效',
  )
}
export type Context = {
  requestId?: string
  tx: Tx
  uid: string
  login: string
  role: RoleCode
  dept: string
  departmentId: string
  version: number
  session: string
  csrf: string
  can: (name: string) => boolean
}
type Event = {
  requestId?: string
  actor: string
  role?: RoleCode
  dept: string
  action: string
  target: string
  result: string
}
import { Problem, check } from './problem'
import { SharedState } from './shared-state'
@Injectable()
export class Access {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SharedState) readonly shared: SharedState,
  ) {}
  async login(req: Request, res: Response) {
    origin(req)
    fields(req.body, 'login', 'password', 'newPassword', 'verifyLegacy')
    const login = str(req.body.login, 10)
    check(/^\d{4,10}$/.test(login))
    const { password, newPassword, verifyLegacy } = req.body
    if (verifyLegacy !== undefined) {
      check(verifyLegacy === true && needsPasswordUpgrade(password) && newPassword === undefined)
    } else if (needsPasswordUpgrade(password)) {
      check(validPassword(newPassword), 400, '旧密码超过 18 位，请同时设置新密码。' + passwordError)
    } else {
      check(validPassword(password), 400, passwordError)
      check(newPassword === undefined)
    }
    const now = Date.now()
    await this.shared.limit('staff-ip:' + (req.ip ?? 'local'), 80)
    await this.shared.limit('staff:' + login, 8)
    const db = this.db.client
    const user = await db.user.findUnique({
      where: { login },
      include: {
        members: {
          where: valid(),
          orderBy: { department: { code: 'asc' } },
          include: { department: true },
        },
      },
    })
    const ok = await matches(password, user?.passwordHash ?? 'missing')
    const dept = user?.members[0]?.department
    const event = {
      requestId: res.locals.requestId,
      actor: login,
      role: user?.role,
      dept: dept?.code ?? 'all',
      action: '登录系统',
      target: login,
    }
    if (!ok || !user?.active || (!dept && user.role !== 'SUPER_ADMIN')) {
      await db.audit.create({ data: { ...event, result: '身份或任职无效' } })
      throw new Problem('工号、密码或科室任职无效', 401)
    }
    // 旧密码预检不签发会话，也不改变密码。正式提交时仍须重新核验原密码和任职。
    if (verifyLegacy) return { requiresPasswordUpgrade: true }
    await this.shared.clear('staff:' + login)
    const hospital = found(await db.hospital.findFirst())
    const token = randomBytes(32).toString('hex')
    const upgradedHash = newPassword === undefined ? undefined : await hashPassword(newPassword)
    // 密码校验期间账号可能已被重置，创建会话前在事务中复核版本。
    const issueSession = () =>
      db.$transaction(
        async (tx) => {
          const current = await tx.user.findUnique({
            where: { id: user.id, version: user.version, active: true },
            select: { id: true },
          })
          check(current, 401, '账号已变更，请重新登录')
          if (upgradedHash) {
            changed(
              (
                await tx.user.updateMany({
                  where: { id: user.id, version: user.version, active: true },
                  data: { passwordHash: upgradedHash, version: { increment: 1 } },
                })
              ).count,
            )
            await tx.session.deleteMany({ where: { userId: user.id } })
            await tx.audit.create({ data: { ...event, action: '升级旧密码', result: '成功' } })
          }
          await tx.session.deleteMany({
            where: { OR: [{ digest: digest(cookie(req)) }, { expiresAt: { lt: new Date() } }] },
          })
          await tx.session.create({
            data: {
              digest: digest(token),
              userId: user.id,
              departmentId: dept?.id,
              expiresAt: new Date(now + hospital.timeout * 60000),
            },
          })
          await tx.audit.create({ data: { ...event, result: '成功' } })
        },
        { isolationLevel: 'Serializable' },
      )
    // 多个职工同时清理过期会话时，PostgreSQL 可能回滚可串行化事务。
    // 只重试已回滚的事务，每次都复核账号版本，限流、密码验证和写 Cookie 仅执行一次。
    for (let attempt = 0; ; attempt++) {
      try {
        await issueSession()
        break
      } catch (error) {
        if ((error as { code?: string })?.code !== 'P2034') throw error
        if (attempt >= 4) throw new Problem('登录状态已变更，请重试', 409)
        await delay(10 * 2 ** attempt + Math.random() * 20)
      }
    }
    res.cookie('hos_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure:
        process.env.NODE_ENV === 'production' || !!process.env.HOS_WEB_ORIGIN?.startsWith('https:'),
      path: '/api',
    })
    return { version: 1 }
  }
  async run<T>(
    req: Request,
    page: string,
    action: string,
    fn: (ctx: Context) => Promise<T>,
    mode?: 'auditSnapshot',
  ) {
    const db = this.db.client
    // 工作区与日志查询读取审计表后还要追加本次访问记录。使用同一快照读取权限、列表和总数，
    // 避免两个只读页面相互触发序列化冲突，审计仍与读取原子提交。
    const snapshot = !demo && req.method === 'GET' && mode === 'auditSnapshot'
    const token = cookie(req)
    const event: Event = {
      requestId: req.res?.locals.requestId,
      actor: '未知',
      dept: 'all',
      action,
      target: Object.values(req.params).join('/')?.slice(0, 100) || action,
      result: '成功',
    }
    try {
      return await db.$transaction(
        async (tx) => {
          const s =
            token &&
            (await tx.session.findUnique({
              where: { digest: digest(token) },
              include: { user: true, department: true },
            }))
          check(s && s.expiresAt > new Date() && s.user.active, 401, '请重新登录')
          const { role, login } = s.user
          let dept = s.department?.code ?? 'all'
          let departmentId = s.departmentId ?? ''
          Object.assign(event, { actor: login, role, dept })
          if (req.method !== 'GET') {
            origin(req)
            check(req.get('x-csrf-token') === csrf(token), 403, '请刷新页面后重试')
          }
          if (action !== '加载工作区' && action !== '退出登录') {
            check(req.get('x-context-version') === String(s.version), 409, '科室已变更，请刷新页面')
          }
          if (role !== 'SUPER_ADMIN' && action !== '退出登录') {
            check(
              s.departmentId &&
                (await tx.membership.findFirst({
                  where: { ...valid(), departmentId: s.departmentId, userId: s.userId },
                })),
              403,
              '科室授权已失效，请重新登录',
            )
          }
          const policy = await tx.policy.findUnique({ where: { role } })
          const can = (name: string) =>
            (pages[role].includes(name) ||
              !!windowPermissions[role]?.includes(name) ||
              knowledgeOptions(role).includes(name)) &&
            Array.isArray(policy?.denied) &&
            !policy.denied.includes(name)
          check(!page || can(page), 403, '无权执行此操作')
          if (page === '用户管理' && req.params.dept) event.dept = str(req.params.dept)
          // 管理员的排班范围只在本次事务内生效，不改变会话或临床数据范围。
          if (page === '科室排班') {
            if (role === 'SUPER_ADMIN') {
              const code = str(req.params.dept)
              const target = found(await tx.department.findUnique({ where: { code } }))
              dept = event.dept = target.code
              departmentId = target.id
              check(target.active || req.method === 'GET', 409, '科室已停用，排班仅可查看')
            } else {
              check(
                role === 'DEPARTMENT_DIRECTOR' && !req.params.dept,
                403,
                '仅可管理当前任职科室的排班',
              )
            }
          }
          const value = await fn({
            requestId: event.requestId,
            tx,
            role,
            login,
            dept,
            uid: s.userId,
            departmentId,
            version: s.version,
            session: s.digest,
            csrf: csrf(token),
            can,
          })
          if (value && typeof value === 'object' && 'id' in value) event.target = String(value.id)
          await tx.audit.create({ data: event }).catch((e) => {
            auditFailed()
            throw e
          })
          return value
        },
        { isolationLevel: snapshot ? 'RepeatableRead' : 'Serializable', timeout: 10000 },
      )
    } catch (e) {
      const code = (e as { code?: string }).code
      const problem =
        databaseProblem(e) ??
        (e instanceof Problem
          ? e
          : code === 'P2002'
            ? new Problem(
                req.get('idempotency-key')
                  ? '记录已提交，请刷新后核对'
                  : '编号、名称或人员当日排班重复',
                409,
              )
            : code === 'P2034' || code === 'P2025'
              ? new Problem('数据已变更，请刷新后重试', 409)
              : new Problem('数据服务暂不可用，请检查数据库和初始化配置', 503))
      if (problem.getStatus() >= 500) await failedUsage(req, db, e)
      if (event.role) {
        try {
          await db.audit.create({ data: { ...event, result: problem.message } })
        } catch {
          auditFailed()
          throw new Problem('审计服务暂不可用', 503)
        }
      }
      throw problem
    }
  }
}
export { demo }
