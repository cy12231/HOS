import type { KnowledgeAction, KnowledgeBase, Prisma, RoleCode } from '@prisma/client'
import type { Request } from 'express'
import {
  changed,
  check,
  fields,
  flag,
  found,
  str,
  ver,
  type Context,
  type Tx,
} from '../operations/access'
import { submitOnce } from '../operations/operation-receipt'
import { capabilities, ceilings, reader, type Scope } from './policy'
import { normalize, template, uuid } from './catalog'

type Body = Record<string, unknown>
const grantable: KnowledgeAction[] = ['READ', 'DOWNLOAD', 'ASK', 'CONTRIBUTE', 'REVIEW', 'PUBLISH']
function nameOf(input: unknown, max = 50) {
  const name = str(input, max)
  check(normalize(name).length > 0, 400, '名称不能为空')
  return name
}
function metadata(body: Body) {
  const name = nameOf(body.name)
  return {
    name,
    normalizedName: normalize(name),
    ...(body.description === undefined ? {} : { description: str(body.description, 300, true) }),
    ...(body.cover === undefined ? {} : { cover: template(body.cover) }),
  }
}
async function uniqueName(
  tx: Tx,
  hospitalId: string,
  departmentId: string | null,
  normalizedName: string,
  id?: string,
) {
  check(
    !(await tx.knowledgeBase.findFirst({
      where: { hospitalId, departmentId, normalizedName, ...(id ? { id: { not: id } } : {}) },
    })),
    409,
    '同一归属范围内已存在同名知识库',
  )
}
async function addTag(tx: Tx, baseId: string, name: string) {
  const normalizedName = normalize(name)
  check(
    !(await tx.knowledgeTag.findFirst({ where: { baseId, normalizedName } })),
    409,
    '库内已有同名标签',
  )
  return tx.knowledgeTag.create({ data: { baseId, name, normalizedName, linked: { create: {} } } })
}

export async function createBase(c: Context, s: Scope, req: Request) {
  check(s.actions.includes('MANAGE'), 403, '无权新建知识库')
  const b: unknown = req.body
  fields(b, 'name', 'type', 'departmentId', 'description', 'cover', 'tags')
  const type = template(b.type)
  const departmentId = b.departmentId == null ? s.departmentId : uuid(b.departmentId)
  check(!s.departmentId || departmentId === s.departmentId, 403, '仅可管理当前科室')
  check(type !== 'DEPARTMENT' || departmentId, 400, '科室资料必须选择科室')
  check(type !== 'PATIENT_SERVICE' || !departmentId, 403, '患者服务库仅限院级管理')
  if (departmentId)
    found(
      await c.tx.department.findFirst({
        where: { id: departmentId, hospitalId: s.hospitalId, active: true },
      }),
    )
  const data = metadata(b),
    tags = b.tags ?? []
  check(Array.isArray(tags) && tags.length <= 30, 400, '一次最多添加 30 个标签')
  const ref = (await submitOnce(
    c.tx,
    req,
    ['知识库建库', s.hospitalId, c.uid, c.departmentId, String(c.version)],
    async () => {
      await uniqueName(c.tx, s.hospitalId, departmentId, data.normalizedName)
      const base = await c.tx.knowledgeBase.create({
        data: {
          hospitalId: s.hospitalId,
          departmentId,
          createdBy: c.uid,
          type,
          cover: type,
          ...data,
        },
      })
      for (const tag of tags) await addTag(c.tx, base.id, nameOf(tag, 30))
      return { id: base.id }
    },
  )) as { id: string }
  return found(
    await c.tx.knowledgeBase.findFirst({
      where: { id: ref.id, hospitalId: s.hospitalId, departmentId },
      select: { id: true, active: true, version: true, accessVersion: true },
    }),
  )
}

export async function authorize(tx: Tx, s: Scope, id: string, action: 'MANAGE' | 'GRANT') {
  const rights = await capabilities(tx, s, id)
  check(rights.actions.includes(action), 403, '无权执行该知识库操作')
  return found(await tx.knowledgeBase.findUnique({ where: { id } }))
}
// 所有目录、状态、授权写入都竞争同一库版本，后续校验失败时整个事务回滚。
async function update(
  tx: Tx,
  base: KnowledgeBase,
  expected: unknown,
  data: Prisma.KnowledgeBaseUpdateManyMutationInput = {},
) {
  const version = ver(expected)
  changed(
    (
      await tx.knowledgeBase.updateMany({
        where: { id: base.id, version },
        data: { ...data, version: { increment: 1 }, accessVersion: { increment: 1 } },
      })
    ).count,
  )
  return { id: base.id, version: version + 1, accessVersion: base.accessVersion + 1 }
}
export async function editBase(tx: Tx, base: KnowledgeBase, b: Body, status: boolean) {
  if (status) {
    fields(b, 'expectedVersion', 'active')
    const active = flag(b.active)
    check(active !== base.active, 409, '知识库状态已变更，请刷新')
    if (active)
      check(
        await tx.knowledgePermission.count({
          where: { baseId: base.id, action: 'READ', effect: 'ALLOW' },
        }),
        409,
        '请先配置阅读授权再启用知识库',
      )
    return { ...(await update(tx, base, b.expectedVersion, { active })), active }
  }
  fields(b, 'name', 'description', 'cover', 'expectedVersion')
  const data = metadata(b)
  await uniqueName(tx, base.hospitalId, base.departmentId, data.normalizedName, base.id)
  return update(tx, base, b.expectedVersion, data)
}

function targets(s: Scope, base: KnowledgeBase) {
  const options: Record<string, KnowledgeAction[]> = {}
  for (const code of Object.keys(ceilings) as RoleCode[]) {
    if (base.departmentId && code === 'SUPER_ADMIN') continue
    options[code] = grantable.filter((a) => s.actions.includes(a) && ceilings[code].includes(a))
  }
  if (base.type === 'PATIENT_SERVICE' && !s.departmentId)
    options.PATIENT = reader.filter((a) => s.actions.includes(a))
  return options
}
export async function permissions(tx: Tx, s: Scope, base: KnowledgeBase, body?: Body) {
  const options = targets(s, base)
  const rules = await tx.knowledgePermission.findMany({
    where: { baseId: base.id, action: { in: grantable } },
    select: {
      id: true,
      subjectType: true,
      roleCode: true,
      departmentId: true,
      action: true,
      effect: true,
    },
  })
  // 保留超出当前操作者授权范围的既有规则，避免用整体替换清除禁止项。
  const editable = rules.filter((r) => options[r.roleCode ?? 'PATIENT']?.includes(r.action))
  if (body === undefined)
    return {
      id: base.id,
      version: base.version,
      options,
      rules: editable.map(({ subjectType, roleCode, departmentId, action, effect }) => ({
        subjectType,
        roleCode,
        departmentId,
        action,
        effect,
      })),
    }
  fields(body, 'rules', 'expectedVersion')
  check(Array.isArray(body.rules) && body.rules.length <= 500)
  const unique = new Set<string>()
  const data: Prisma.KnowledgePermissionCreateManyInput[] = body.rules.map((rule: unknown) => {
    fields(rule, 'subjectType', 'roleCode', 'departmentId', 'action', 'effect')
    const { subjectType, effect } = rule
    check(subjectType === 'STAFF' || subjectType === 'PATIENT')
    check(effect === 'ALLOW' || effect === 'DENY')
    const roleCode = subjectType === 'STAFF' ? (str(rule.roleCode) as RoleCode) : null
    check(roleCode ? Object.hasOwn(ceilings, roleCode) : rule.roleCode == null)
    const action = str(rule.action) as KnowledgeAction
    check(options[roleCode ?? 'PATIENT']?.includes(action), 403, '授权超出可分配范围')
    const departmentId = rule.departmentId == null ? null : uuid(rule.departmentId)
    check(!base.departmentId || base.departmentId === departmentId, 403, '科室库仅允许本科室授权')
    check(subjectType !== 'PATIENT' || !departmentId, 403, '患者授权不可指定科室')
    check(roleCode !== 'SUPER_ADMIN' || !departmentId, 400, '超级管理员无任职科室')
    const key = [roleCode, departmentId, action].join('/')
    check(!unique.has(key), 409, '同一对象的同一权限只能配置一次')
    unique.add(key)
    return { baseId: base.id, subjectType, roleCode, departmentId, action, effect }
  })
  const ids = Array.from(new Set(data.flatMap((r) => (r.departmentId ? [r.departmentId] : []))))
  if (ids.length)
    check(
      (await tx.department.count({
        where: { id: { in: ids }, hospitalId: s.hospitalId, active: true },
      })) === ids.length,
      403,
      '请选择本院有效科室',
    )
  const result = await update(tx, base, body.expectedVersion)
  await tx.knowledgePermission.deleteMany({
    where: { baseId: base.id, id: { in: editable.map((r) => r.id) } },
  })
  if (data.length) await tx.knowledgePermission.createMany({ data })
  return { ...result, previousCount: editable.length, ruleCount: data.length }
}

export async function taxonomy(tx: Tx, s: Scope, req: Request, category: boolean) {
  const id = req.params.item ? uuid(req.params.item) : undefined
  const b: Body = req.body ?? {}
  const remove = req.method === 'DELETE'
  fields(
    b,
    'expectedVersion',
    ...(remove ? [] : category ? ['name', 'parentId', 'sort'] : ['name']),
  )
  const old = id
    ? found(
        category
          ? await tx.knowledgeCategory.findUnique({ where: { id } })
          : await tx.knowledgeTag.findUnique({ where: { id } }),
      )
    : null
  const baseId = old?.baseId ?? uuid(req.params.base)
  const base = await authorize(tx, s, baseId, 'MANAGE')
  const match = req.get('if-match')?.replace(/^"(\d+)"$/, '$1')
  const expected = match === undefined ? b.expectedVersion : Number(match)
  if (match !== undefined)
    check(
      /^\d+$/.test(match) && (b.expectedVersion === undefined || b.expectedVersion === expected),
    )
  const result = await update(tx, base, expected)
  if (remove && id) {
    if (category) {
      check(
        !(await tx.knowledgeDocument.count({ where: { baseId, categoryId: id } })),
        409,
        '分类下仍有文档（含回收站），请先迁移文档',
      )
      check(
        !(await tx.knowledgeCategory.count({ where: { baseId, parentId: id } })),
        409,
        '请先移动或删除子分类',
      )
      await tx.knowledgeCategory.delete({ where: { id } })
    } else await tx.knowledgeTag.delete({ where: { id } })
    return result
  }
  if (!category) {
    const name = nameOf(b.name, 30),
      normalizedName = normalize(name)
    if (!id) return { ...result, itemId: (await addTag(tx, baseId, name)).id }
    check(
      !(await tx.knowledgeTag.count({ where: { baseId, normalizedName, id: { not: id } } })),
      409,
      '库内已有同名标签',
    )
    await tx.knowledgeTag.update({ where: { id }, data: { name, normalizedName } })
    return { ...result, itemId: id }
  }
  const current = old && 'parentId' in old ? old : null
  const name = nameOf(b.name === undefined ? current?.name : b.name)
  const parentId =
    b.parentId === undefined
      ? (current?.parentId ?? null)
      : b.parentId === null
        ? null
        : uuid(b.parentId)
  const sort = b.sort ?? current?.sort ?? 0
  check(typeof sort === 'number' && Number.isInteger(sort) && sort >= 0 && sort <= 9999)
  const nodes = await tx.knowledgeCategory.findMany({
    where: { baseId },
    select: { id: true, parentId: true, name: true },
  })
  const parents = new Map(nodes.map((n) => [n.id, n.parentId]))
  const seen = new Set<string>(id ? [id] : [])
  for (let p = parentId; p !== null; p = parents.get(p) ?? null) {
    check(parents.has(p), 400, '上级分类须在同一知识库')
    check(!seen.has(p), 409, '分类不能移动到自身或下级分类中')
    seen.add(p)
  }
  check(
    !nodes.some(
      (n) => n.id !== id && n.parentId === parentId && normalize(n.name) === normalize(name),
    ),
    409,
    '同级分类不能重名',
  )
  const data = { name, parentId, sort }
  const item = id
    ? await tx.knowledgeCategory.update({
        where: { id },
        data: { ...data, version: { increment: 1 } },
      })
    : await tx.knowledgeCategory.create({ data: { baseId, ...data } })
  return { ...result, itemId: item.id }
}
