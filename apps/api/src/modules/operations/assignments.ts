import { createHash } from 'node:crypto'
import { changed, check, fields, found, str, valid, ver, type Context, type Tx } from './access'
import { localDay } from './database'

// 保留已接诊、已完成和已交接记录的原归属。撤销任职时只检查受影响的科室。
export async function checkPending(
  tx: Tx,
  userId: string,
  departmentId?: string | { notIn: string[] },
) {
  const visits = await tx.encounter.count({
    where: { doctorId: userId, departmentId, cancelledAt: null, seen: false },
  })
  const care = await tx.careAssignment.count({
    where: { nurseId: userId, departmentId, active: true, completed: false },
  })
  const remaining = [visits && visits + ' 条候诊', care && care + ' 条未完成护理'].filter(Boolean)
  const help =
    typeof departmentId === 'string'
      ? '请联系超级管理员转交后再保存。'
      : '请在用户管理中点击「查看分工」，转交后再保存。'
  check(!remaining.length, 409, '仍有 ' + remaining.join('、') + '。' + help)
}

type Kind = 'visit' | 'care'
const taskKey = (id: string, kind: Kind) =>
  createHash('sha256')
    .update(kind + '/' + id)
    .digest('hex')

async function pending(tx: Tx, userId: string, kind: Kind, departmentId?: string) {
  const select = { id: true, departmentId: true, startedAt: true }
  const records =
    kind === 'visit'
      ? await tx.encounter.findMany({
          where: { doctorId: userId, departmentId, cancelledAt: null, seen: false },
          select,
        })
      : (
          await tx.careAssignment.findMany({
            where: { nurseId: userId, departmentId, active: true, completed: false },
            select: { encounter: { select } },
          })
        ).map((row) => row.encounter)
  return records.map((row) => ({ ...row, key: taskKey(row.id, kind) }))
}

function eligible(userId: string, kind: Kind, departmentId: string) {
  return {
    ...valid(),
    departmentId,
    userId: { not: userId },
    user: { active: true, role: kind === 'visit' ? ('DOCTOR' as const) : ('NURSE' as const) },
  }
}

export async function assignments(c: Context, login: string) {
  const { tx } = c
  const user = found(
    await tx.user.findUnique({ where: { login }, select: { id: true, version: true } }),
  )
  const userId = user.id
  const visits = await pending(tx, userId, 'visit')
  const care = await pending(tx, userId, 'care')
  const seen = await tx.encounter.groupBy({
    by: ['departmentId'],
    where: { doctorId: userId, seen: true },
    _count: true,
  })
  const completed = await tx.careAssignment.groupBy({
    by: ['departmentId'],
    where: { nurseId: userId, completed: true },
    _count: true,
  })
  const shifts = await tx.schedule.groupBy({
    by: ['departmentId'],
    where: { userId, day: { gte: localDay() } },
    _count: true,
  })
  const ids = [
    ...new Set([...visits, ...care, ...seen, ...completed, ...shifts].map((r) => r.departmentId)),
  ]
  const depts = await tx.department.findMany({
    where: { id: { in: ids } },
    orderBy: { name: 'asc' },
  })
  const groups = []
  for (const d of depts) {
    const tasks = []
    for (const kind of ['visit', 'care'] as const) {
      const rows = (kind === 'visit' ? visits : care)
        .filter((r) => r.departmentId === d.id)
        .sort((a, b) => +a.startedAt - +b.startedAt || a.key.localeCompare(b.key))
      if (!rows.length) continue
      const candidates = await tx.membership.findMany({
        where: eligible(userId, kind, d.id),
        orderBy: { user: { login: 'asc' } },
        select: {
          user: { select: { login: true, name: true } },
          care:
            kind === 'care'
              ? {
                  where: {
                    encounterId: { in: rows.map((r) => r.id) },
                    OR: [{ active: true }, { completed: true }],
                  },
                  select: { encounterId: true },
                }
              : false,
        },
      })
      tasks.push({
        kind,
        items: rows.map((r) => ({
          key: r.key,
          time: new Date(+r.startedAt + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '),
        })),
        candidates: candidates.map((m) => ({
          ...m.user,
          blocked: m.care?.map((a) => taskKey(a.encounterId, kind)) ?? [],
        })),
      })
    }
    groups.push({
      dept: d.code,
      name: d.name,
      active: d.active,
      tasks,
      seen: seen.find((r) => r.departmentId === d.id)?._count ?? 0,
      completed: completed.find((r) => r.departmentId === d.id)?._count ?? 0,
      shifts: shifts.find((r) => r.departmentId === d.id)?._count ?? 0,
    })
  }
  return { version: user.version, groups }
}

export async function transfer(
  c: Context,
  login: string,
  dept: string,
  b: Record<string, unknown>,
) {
  fields(b, 'kind', 'recipient', 'keys', 'expectedVersion')
  const { tx } = c
  const { kind, keys } = b
  check(kind === 'visit' || kind === 'care')
  check(
    Array.isArray(keys) &&
      keys.length > 0 &&
      keys.every((k) => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)) &&
      new Set(keys).size === keys.length,
  )
  const recipient = str(b.recipient, 10)
  check(login !== recipient, 400, '不能转交给本人')
  const source = found(
    await tx.user.findUnique({ where: { login }, select: { id: true, version: true } }),
  )
  changed(Number(source.version === ver(b.expectedVersion)))
  const d = found(await tx.department.findUnique({ where: { code: dept } }))
  check(d.active, 409, '该科室已停用，请先恢复科室再转交')
  const where = eligible(source.id, kind, d.id)
  const target = await tx.membership.findFirst({
    where: { ...where, user: { ...where.user, login: recipient } },
    select: { userId: true },
  })
  check(target, 409, '接收人必须是本科室任职有效的在岗' + (kind === 'visit' ? '医生' : '护士'))
  const wanted = new Set(keys)
  const rows = (await pending(tx, source.id, kind, d.id)).filter((r) => wanted.has(r.key))
  check(rows.length === keys.length, 409, '分工已发生变化，请刷新后重试')
  const ids = rows.map((r) => r.id)
  if (kind === 'visit') {
    const moved = await tx.encounter.updateMany({
      where: { id: { in: ids }, doctorId: source.id, departmentId: d.id, seen: false },
      data: { doctorId: target.userId },
    })
    changed(Number(moved.count === ids.length))
  } else {
    await moveCare(tx, d.id, ids, source.id, target.userId)
  }
  const label = kind === 'visit' ? '候诊' : '护理'
  await tx.audit.createMany({
    data: rows.map((r) => ({
      actor: c.login,
      role: c.role,
      dept,
      action: label + '交接明细',
      target: login + ' → ' + recipient + ' · ' + r.key,
      result: '成功',
    })),
  })
  return { id: login + ' → ' + recipient + ' · ' + label + ' ' + rows.length + ' 条' }
}

export async function moveCare(
  tx: Tx,
  departmentId: string,
  ids: string[],
  from: string,
  to: string,
) {
  const filter = { departmentId, encounterId: { in: ids } }
  const existing = await tx.careAssignment.findMany({
    where: { ...filter, nurseId: to },
  })
  check(
    existing.every((a) => !a.active && !a.completed),
    409,
    '接收人已有相关护理分工，请重新选择',
  )
  const moved = await tx.careAssignment.updateMany({
    where: { ...filter, nurseId: from, active: true, completed: false },
    data: { active: false },
  })
  changed(Number(moved.count === ids.length))
  const prior = new Set(existing.map((a) => a.encounterId))
  if (prior.size)
    await tx.careAssignment.updateMany({
      where: { ...filter, nurseId: to, active: false, completed: false },
      data: { active: true },
    })
  const additions = ids
    .filter((id) => !prior.has(id))
    .map((encounterId) => ({
      encounterId,
      departmentId,
      nurseId: to,
    }))
  if (additions.length) await tx.careAssignment.createMany({ data: additions })
  await tx.clinicalEntry.updateMany({
    where: {
      encounterId: { in: ids },
      kind: 'TASK',
      assigneeId: from,
      status: { in: ['待执行', '进行中'] },
    },
    data: { assigneeId: to, version: { increment: 1 } },
  })
}
