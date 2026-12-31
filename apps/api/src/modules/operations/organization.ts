import { randomUUID } from 'node:crypto'
import { staffKnowledge, knowledgeOptions } from '../knowledge/policy'
import { passwordError, validPassword } from '../../../../../packages/contracts/password.cjs'
import { type RoleCode } from '@prisma/client'
import {
  check,
  changed,
  fields,
  flag,
  found,
  pages,
  windowPermissions,
  str,
  valid,
  ver,
  type Context,
} from './access'
import { demo, hashPassword, localDay } from './database'
import { pagination } from './queries'
import { checkPending } from './assignments'

export async function members(c: Context, dept: string, q: Record<string, unknown>) {
  check(c.dept === dept, 403, '无权访问其他科室')
  fields(q, 'page', 'pageSize', 'keyword', 'role', 'status')
  const { page, pageSize, take, skip } = pagination(q)
  const keyword = str(q.keyword ?? '', 60, true)
  const role = q.role ?? ''
  check(role === '' || role === '医生' || role === '护士')
  check(q.status === undefined || q.status === '启用' || q.status === '停用' || q.status === '')
  const where = {
    departmentId: c.departmentId,
    granted: true,
    user: {
      role: {
        in: (role ? [role === '医生' ? 'DOCTOR' : 'NURSE'] : ['DOCTOR', 'NURSE']) as RoleCode[],
      },
      OR: [{ name: { contains: keyword } }, { login: { contains: keyword } }],
    },
    active: q.status ? q.status === '启用' : undefined,
  }
  const total = await c.tx.membership.count({ where })
  const rows = await c.tx.membership.findMany({
    where,
    skip,
    take,
    orderBy: { user: { login: 'asc' } },
    include: {
      user: { select: { login: true, active: true, name: true, photo: true, identity: true } },
    },
  })
  return {
    items: rows.map((m) => ({
      id: m.user.login,
      name: m.user.name,
      role: m.user.identity.displayName,
      photo: m.user.photo,
      dept,
      active: m.active,
      enabled: m.user.active,
      intro: m.intro,
      triage: m.triage,
      examAllowed: m.examAllowed,
      version: m.version,
      validFrom: localDay(m.validFrom),
      validUntil: m.validUntil ? localDay(new Date(+m.validUntil - 1)) : '',
    })),
    total,
    page,
    pageSize,
  }
}
const logTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

export async function workspace(c: Context) {
  const { tx, uid, role, can } = c
  const admin = role === 'SUPER_ADMIN'
  const h = found(await tx.hospital.findFirst())
  const self = found(
    await tx.user.findUnique({
      where: { id: uid },
      include: {
        identity: true,
        members: {
          where: valid(),
          include: { department: true },
          orderBy: { department: { code: 'asc' } },
        },
      },
    }),
  )
  const depts = admin
    ? await tx.department.findMany({ orderBy: { code: 'asc' } })
    : self.members.map((m) => m.department)
  const departments = depts.map((d) => ({
    id: d.code,
    name: d.name,
    location: d.location,
    clinicEnabled: d.clinicEnabled,
    active: d.active,
    version: d.version,
  }))
  const me = {
    id: self.login,
    name: self.name,
    photo: self.photo,
    phone: self.phone,
    role: self.identity.displayName,
    active: true,
    dept: c.dept,
    otherDepts: admin ? [] : departments.map((d) => d.id).filter((id) => id !== c.dept),
    version: self.version,
  }
  const users = [me]
  if (admin && (can('用户管理') || can('科室管理'))) {
    const rows = await tx.user.findMany({
      include: {
        identity: true,
        members: {
          where: { granted: true },
          include: { department: true },
          orderBy: { department: { code: 'asc' } },
        },
      },
      orderBy: { login: 'asc' },
    })
    for (const r of rows) {
      if (r.id === uid) continue
      const ids = r.members.map((m) => m.department.code)
      users.push({
        id: r.login,
        role: r.identity.displayName,
        name: r.name,
        phone: can('用户管理') ? r.phone : '',
        active: r.active,
        photo: r.photo,
        version: r.version,
        dept: ids[0] ?? (r.role === 'SUPER_ADMIN' ? 'all' : ''),
        otherDepts: ids.slice(1),
      })
    }
  } else if (!admin && (can('科室排班') || can('科室患者') || role === 'NURSE')) {
    const rows = await tx.membership.findMany({
      where: {
        ...valid(),
        departmentId: c.departmentId,
        user: { active: true, role: role === 'NURSE' ? 'NURSE' : { in: ['DOCTOR', 'NURSE'] } },
      },
      select: { user: { select: { login: true, identity: true, name: true, photo: true } } },
    })
    for (const { user: r } of rows)
      if (r.login !== me.id)
        users.push({
          id: r.login,
          name: r.name,
          role: r.identity.displayName,
          photo: r.photo,
          phone: '',
          active: true,
          dept: c.dept,
          otherDepts: [],
          version: 0,
        })
  }
  const policies = await tx.policy.findMany({
    where: can('角色权限') ? {} : { role },
    include: { identity: true },
  })
  const logs = can('操作日志')
    ? (await tx.audit.findMany({ orderBy: { time: 'desc' }, take: 6 })).map((l) => ({
        actor: l.actor,
        dept: l.dept,
        action: l.action + ' · ' + l.target + ' · ' + l.result,
        time: logTime.format(l.time),
      }))
    : []
  return {
    demo,
    knowledgeEnabled: staffKnowledge(c),
    businessDay: localDay(),
    user: me,
    users,
    departments,
    logs,
    csrf: c.csrf,
    version: c.version,
    hospitalId: h.id,
    hospitalVersion: h.version,
    hospital: { 医院名称: h.name, 医院地址: h.address, 联系电话: h.phone },
    settings: { 每页条数: String(h.pageSize), 会话超时: String(h.timeout), 系统公告: h.notice },
    denied: Object.fromEntries(policies.map((p) => [p.identity.displayName, p.denied])),
    policyVersions: Object.fromEntries(policies.map((p) => [p.identity.displayName, p.version])),
    windowPolicyOptions: can('角色权限')
      ? Object.fromEntries(
          policies.map((p) => [p.identity.displayName, windowPermissions[p.role] ?? []]),
        )
      : undefined,
    windowPermissions: (windowPermissions[role] ?? []).filter(can),
    knowledgePolicyOptions:
      staffKnowledge(c) && can('角色权限')
        ? Object.fromEntries(
            policies.map((p) => [p.identity.displayName, knowledgeOptions(p.role)]),
          )
        : undefined,
    permissions: pages[role]
      .filter(can)
      .filter((p) => !['新增患者', '账号激活'].includes(p) || can('患者查档'))
      .filter((p) => p !== '诊断管理' || can('电子病历'))
      .filter(
        (p) =>
          !['患者报到', '候诊管理'].includes(p) ||
          self.members.some((m) => m.departmentId === c.departmentId && m.triage),
      ),
    examAllowed: self.members.some((m) => m.departmentId === c.departmentId && m.examAllowed),
  }
}
type Body = Record<string, unknown>
export async function hospital(c: Context, id: string, b: Body) {
  fields(b, 'name', 'address', 'phone', 'expectedVersion')
  const data = {
    name: str(b.name),
    address: str(b.address),
    phone: str(b.phone),
    version: { increment: 1 },
  }
  changed(
    (await c.tx.hospital.updateMany({ where: { id, version: ver(b.expectedVersion) }, data }))
      .count,
  )
  return { id }
}
export async function settings(c: Context, b: Body) {
  fields(b, 'notice', 'pageSize', 'timeout', 'expectedVersion')
  const pageSize = ver(b.pageSize),
    timeout = ver(b.timeout)
  check(
    [6, 10, 20].includes(pageSize) && timeout >= 5 && timeout <= 240,
    400,
    '会话超时需为 5 至 240 分钟',
  )
  const h = found(await c.tx.hospital.findFirst())
  changed(
    (
      await c.tx.hospital.updateMany({
        where: { id: h.id, version: ver(b.expectedVersion) },
        data: { notice: str(b.notice, 800), pageSize, timeout, version: { increment: 1 } },
      })
    ).count,
  )
  return { id: h.id }
}
export async function department(c: Context, code: string | undefined, b: Body) {
  fields(b, 'name', 'location', 'active', ...(code ? ['expectedVersion'] : []))
  const data = { name: str(b.name), location: str(b.location), active: flag(b.active) }
  if (!code) {
    const h = found(await c.tx.hospital.findFirst())
    return {
      id: (
        await c.tx.department.create({ data: { ...data, hospitalId: h.id, code: randomUUID() } })
      ).code,
    }
  }
  if (!data.active) {
    check(
      !(await c.tx.cashWindow.count({ where: { department: { code }, active: true } })),
      409,
      '请先停用本科室的收费窗口',
    )
    const pending = await c.tx.schedule.count({
      where: { member: { department: { code } }, day: { gte: localDay() } },
    })
    check(
      !pending,
      409,
      '该科室今天及以后还有 ' + pending + ' 条排班，请先移除这些排班再停用科室。',
    )
  }
  changed(
    (
      await c.tx.department.updateMany({
        where: { code, version: ver(b.expectedVersion) },
        data: { ...data, version: { increment: 1 } },
      })
    ).count,
  )
  if (!data.active) await c.tx.session.deleteMany({ where: { department: { code } } })
  return { id: code }
}
export async function permissions(c: Context, name: string, b: Body) {
  fields(b, 'denied', 'expectedVersion')
  const { code } = found(await c.tx.role.findUnique({ where: { displayName: name } }))
  const denied = b.denied
  check(
    Array.isArray(denied) &&
      denied.every(
        (p) =>
          (pages[code].slice(code === 'CASHIER' ? 0 : 1).includes(p) && p !== '角色权限') ||
          windowPermissions[code]?.includes(p) ||
          knowledgeOptions(code).includes(p),
      ),
  )
  changed(
    (
      await c.tx.policy.updateMany({
        where: { role: code, version: ver(b.expectedVersion) },
        data: { denied, version: { increment: 1 } },
      })
    ).count,
  )
  return { id: name }
}
function checkedPassword(value: unknown) {
  check(validPassword(value), 400, passwordError)
  return value
}

export async function setPassword(c: Context, login: string, b: Body) {
  fields(b, 'password', 'expectedVersion')
  const password = checkedPassword(b.password)
  const version = ver(b.expectedVersion)
  const user = found(
    await c.tx.user.findUnique({
      where: { login },
      select: { id: true, version: true },
    }),
  )
  changed(Number(user.version === version))
  const passwordHash = await hashPassword(password)
  const updated = await c.tx.user.updateMany({
    where: { id: user.id, version },
    data: { passwordHash, version: { increment: 1 } },
  })
  changed(updated.count)
  await c.tx.session.deleteMany({ where: { userId: user.id } })
  return { id: login, version: version + 1, signedOut: c.uid === user.id }
}

export async function account(c: Context, id: string | undefined, b: Body) {
  fields(
    b,
    'name',
    'role',
    'phone',
    'active',
    'departments',
    ...(id ? ['expectedVersion'] : ['login', 'password']),
  )
  const login = id ?? str(b.login, 10)
  check(/^\d{4,10}$/.test(login))
  const { tx } = c
  const role = found(await tx.role.findUnique({ where: { displayName: str(b.role) } })).code
  const active = flag(b.active)
  const codes = b.departments
  check(
    Array.isArray(codes) &&
      codes.every((k) => typeof k === 'string') &&
      (role === 'SUPER_ADMIN' ? codes.length === 0 : codes.length > 0),
    400,
    '请检查角色和任职科室',
  )
  const depts = await tx.department.findMany({ where: { code: { in: codes }, active: true } })
  check(depts.length === codes.length, 400, '请选择有效且不重复的科室')
  const data = { login, name: str(b.name), phone: str(b.phone, 40, true), role, active }
  if (!id) {
    await tx.user.create({
      data: {
        ...data,
        passwordHash: await hashPassword(checkedPassword(b.password)),
        members: { create: depts.map((d) => ({ departmentId: d.id })) },
      },
    })
  } else {
    const current = found(
      await tx.user.findUnique({ where: { login }, include: { members: true } }),
    )
    check(c.login !== login || (role === 'SUPER_ADMIN' && active), 409, '当前账号需保留管理权限')
    const ids = depts.map((d) => d.id)
    const affected = role !== current.role || !active ? undefined : { notIn: ids }
    if (
      role !== current.role ||
      !active ||
      current.members.some((m) => m.granted && !ids.includes(m.departmentId))
    )
      await checkPending(tx, current.id, affected)
    check(
      !(await tx.schedule.count({
        where: {
          userId: current.id,
          day: { gte: localDay() },
          departmentId: affected,
        },
      })),
      409,
      '仍有今天或以后的排班，请点击「查看分工」核对，再到「科室排班」调整。',
    )
    if (current.role === 'CASHIER') {
      const scheduled = await tx.cashWindowSchedule.findFirst({
        where: {
          cashierId: current.id,
          departmentId: affected,
          status: { in: ['DRAFT', 'PUBLISHED', 'IN_PROGRESS', 'EXCEPTION'] },
        },
        select: { window: { select: { name: true } } },
      })
      check(!scheduled, 409, '请先处理「' + scheduled?.window.name + '」未完成的窗口排班')
      const linked = await tx.cashWindow.findFirst({
        where: { staff: { some: { id: current.id } }, departmentId: affected },
        select: { name: true },
      })
      check(!linked, 409, '请先进入「收费窗口」，解除「' + linked?.name + '」的人员授权')
    }
    if (
      role !== current.role ||
      !active ||
      current.members.some((m) => m.granted && !ids.includes(m.departmentId))
    )
      await tx.membership.updateMany({
        where: { userId: current.id, departmentId: affected },
        data: { triage: false, examAllowed: false, intro: '' },
      })
    if (role !== current.role) {
      const previous = found(await tx.role.findUnique({ where: { code: current.role } }))
      await tx.audit.create({
        data: {
          actor: c.login,
          role: c.role,
          dept: c.dept,
          action: '更换系统角色',
          target: login + ' · ' + previous.displayName + ' → ' + str(b.role),
          result: '成功',
        },
      })
    }
    changed(
      (
        await tx.user.updateMany({
          where: { login, version: ver(b.expectedVersion) },
          data: { ...data, version: { increment: 1 } },
        })
      ).count,
    )
    await tx.membership.updateMany({
      where: { userId: current.id, granted: true, departmentId: { notIn: ids } },
      data: { granted: false, active: false, version: { increment: 1 } },
    })
    for (const departmentId of ids) {
      const key = { departmentId, userId: current.id }
      const old = current.members.find((m) => m.departmentId === departmentId)
      if (!old) await tx.membership.create({ data: key })
      else if (!old.granted)
        await tx.membership.update({
          where: { userId_departmentId: key },
          data: {
            active: true,
            granted: true,
            validFrom: new Date(),
            validUntil: null,
            version: { increment: 1 },
          },
        })
    }
    if (c.uid !== current.id) await tx.session.deleteMany({ where: { userId: current.id } })
  }
  return { id: login }
}
