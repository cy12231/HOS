import type { Request } from 'express'
import { capabilities, type Scope } from './policy'
import { check, fields, found, str, ver, changed, type Tx } from '../operations/access'
import { uuid, visible } from './catalog'

const now = () => new Date()
function date(value: unknown, required = false) {
  if (value === undefined || value === null || value === '') {
    check(!required, 400, '请填写日期')
    return null
  }
  const text = str(value, 40)
  check(Number.isFinite(Date.parse(text)), 400, '日期格式无效')
  return new Date(text)
}
async function grant(tx: Tx, s: Scope, userId: string, departmentId?: string | null) {
  if (s.role === 'SUPER_ADMIN') return true
  return !!(await tx.knowledgeReviewerGrant.findFirst({
    where: {
      hospitalId: s.hospitalId,
      userId,
      revokedAt: null,
      validFrom: { lte: now() },
      validUntil: { gt: now() },
      ...(departmentId
        ? { OR: [{ departmentId: null }, { departmentId }] }
        : { departmentId: null }),
    },
  }))
}
async function target(tx: Tx, s: Scope, id: string) {
  const version = found(
    await tx.knowledgeDocumentVersion.findUnique({
      where: { id },
      include: { document: { include: { base: true } } },
    }),
  )
  const caps = await capabilities(tx, s, version.document.baseId)
  check(
    caps.actions.includes('REVIEW') || caps.actions.includes('PUBLISH'),
    403,
    '没有知识审核权限',
  )
  return { version, caps }
}
function body(req: Request) {
  const b = req.body ?? {}
  fields(b, 'expectedVersion', 'comment', 'action', 'audience', 'effectiveAt', 'expiresAt')
  const action = String(b.action ?? '').toUpperCase()
  check(['APPROVE', 'REJECT'].includes(action), 400, '审核动作无效')
  const audience = b.audience === undefined ? 'STAFF' : String(b.audience).toUpperCase()
  check(['STAFF', 'PATIENT'].includes(audience), 400, '发布范围无效')
  return {
    b,
    action,
    audience,
    comment: str(b.comment ?? '', 1000, true),
    effectiveAt: date(b.effectiveAt),
    expiresAt: date(b.expiresAt),
  }
}
export async function submit(tx: Tx, s: Scope, actor: string, req: Request) {
  const version = found(
    await tx.knowledgeDocumentVersion.findUnique({
      where: { id: uuid(req.params.file) },
      include: { document: true },
    }),
  )
  const caps = await capabilities(tx, s, version.document.baseId)
  check(caps.actions.includes('CONTRIBUTE'), 403, '没有知识投稿权限')
  check(version.createdBy === actor, 403, '只有文档作者可以提交审核')
  check(
    ['DRAFT', 'REJECTED', 'WITHDRAWN'].includes(version.reviewState),
    409,
    '当前版本不能重复提交审核',
  )
  check(version.processState === 'READY', 409, '文档尚未索引完成')
  const expected = ver(req.body?.expectedVersion ?? version.document.version)
  changed(
    (
      await tx.knowledgeDocument.updateMany({
        where: { id: version.documentId, version: expected },
        data: { version: { increment: 1 } },
      })
    ).count,
  )
  await tx.knowledgeDocumentVersion.update({
    where: { id: version.id },
    data: { reviewState: 'IN_REVIEW' },
  })
  await tx.knowledgeReview.create({
    data: {
      versionId: version.id,
      reviewerId: actor,
      action: 'SUBMITTED',
      contentDigest: version.sha256,
      audience: 'STAFF',
    },
  })
  return { versionId: version.id, reviewState: 'IN_REVIEW' }
}
export async function listReviews(tx: Tx, s: Scope, actor: string, req: Request) {
  fields(req.query, 'baseId', 'status', 'page', 'pageSize')
  check(s.role, 403, '职工身份才可查看审核列表')
  const page = Math.max(1, Number(req.query.page ?? 1)),
    pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize ?? 20)))
  const rows = await tx.knowledgeDocumentVersion.findMany({
    where: {
      isLatest: true,
      reviewState: String(req.query.status ?? 'IN_REVIEW'),
      document: {
        deletedAt: null,
        base: {
          OR: [visible(s, false, 'REVIEW'), visible(s, false, 'PUBLISH')],
          hospitalId: s.hospitalId,
          ...(req.query.baseId ? { id: uuid(req.query.baseId) } : {}),
        },
      },
    },
    include: {
      document: {
        include: {
          base: { select: { id: true, name: true, departmentId: true } },
          category: { select: { name: true } },
        },
      },
      reviews: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
    orderBy: { createdAt: 'asc' },
    skip: (page - 1) * pageSize,
    take: pageSize,
  })
  const items = []
  for (const row of rows)
    if (await grant(tx, s, actor, row.document.base.departmentId))
      items.push({
        id: row.id,
        documentId: row.documentId,
        title: row.document.title,
        base: row.document.base.name,
        category: row.document.category.name,
        revision: row.revision,
        reviewState: row.reviewState,
        processState: row.processState,
        bytes: row.bytes,
        createdAt: row.createdAt,
        lastReview: row.reviews[0] ?? null,
      })
  return { page, pageSize, items }
}
export async function review(tx: Tx, s: Scope, actor: string, req: Request) {
  const { version, caps } = await target(tx, s, uuid(req.params.file))
  check(caps.actions.includes('REVIEW'), 403, '没有知识审核权限')
  check(version.reviewState === 'IN_REVIEW', 409, '当前版本不在审核中')
  check(version.createdBy !== actor, 403, '作者不能审核自己的文档')
  check(await grant(tx, s, actor, version.document.base.departmentId), 403, '未获得专业审核授权')
  const { action, audience, comment } = body(req)
  check(action === 'APPROVE' || comment.length > 0, 400, '驳回时必须填写原因')
  if (action === 'APPROVE' && audience === 'PATIENT')
    check(
      version.document.base.type === 'PATIENT_SERVICE' && !version.document.base.departmentId,
      400,
      '只有院级患者服务库可以发布给患者',
    )
  const state = action === 'APPROVE' ? 'APPROVED' : 'REJECTED'
  changed(
    (
      await tx.knowledgeDocumentVersion.updateMany({
        where: {
          id: version.id,
          reviewState: 'IN_REVIEW',
          isLatest: true,
          document: { deletedAt: null },
        },
        data: { reviewState: state },
      })
    ).count,
  )
  await tx.knowledgeReview.create({
    data: {
      versionId: version.id,
      reviewerId: actor,
      action: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      comment,
      contentDigest: version.sha256,
      audience,
    },
  })
  return { versionId: version.id, reviewState: state, audience }
}
export async function publish(tx: Tx, s: Scope, actor: string, req: Request) {
  const { version, caps } = await target(tx, s, uuid(req.params.file))
  check(caps.actions.includes('PUBLISH'), 403, '没有知识发布权限')
  check(version.isLatest && !version.document.deletedAt, 409, '仅可发布未删除文档的最新版本')
  check(await grant(tx, s, actor, version.document.base.departmentId), 403, '未获得专业审核授权')
  check(version.createdBy !== actor, 403, '作者不能发布自己的文档')
  check(
    version.reviewState === 'APPROVED' &&
      version.processState === 'READY' &&
      version.activeGeneration > 0,
    409,
    '文档尚未审核通过或索引未就绪',
  )
  const parsed = body({ body: { ...req.body, action: 'APPROVE' } } as Request)
  const approval = await tx.knowledgeReview.findFirst({
    where: { versionId: version.id, action: 'APPROVED' },
    orderBy: { createdAt: 'desc' },
  })
  check(
    approval && approval.audience === parsed.audience && approval.contentDigest === version.sha256,
    409,
    '发布受众或内容与审核结果不一致',
  )
  const expected = ver(parsed.b.expectedVersion ?? version.document.version)
  changed(
    (
      await tx.knowledgeDocument.updateMany({
        where: { id: version.documentId, version: expected },
        data: { version: { increment: 1 } },
      })
    ).count,
  )
  const effectiveAt = parsed.effectiveAt,
    expiresAt = parsed.expiresAt
  check(!expiresAt || !effectiveAt || expiresAt > effectiveAt, 400, '失效时间必须晚于生效时间')
  if (parsed.audience === 'PATIENT')
    check(
      version.document.base.type === 'PATIENT_SERVICE' && !version.document.base.departmentId,
      400,
      '只有院级患者服务库可以发布给患者',
    )
  await tx.knowledgeDocumentVersion.updateMany({
    where: { documentId: version.documentId, reviewState: 'PUBLISHED' },
    data: { reviewState: 'WITHDRAWN' },
  })
  await tx.knowledgeDocumentVersion.update({
    where: { id: version.id },
    data: {
      reviewState: 'PUBLISHED',
      audience: parsed.audience,
      effectiveAt,
      expiresAt,
      publishedAt: now(),
    },
  })
  await tx.knowledgeDocument.update({
    where: { id: version.documentId },
    data: { currentVersionId: version.id },
  })
  await tx.knowledgeReview.create({
    data: {
      versionId: version.id,
      reviewerId: actor,
      action: 'PUBLISHED',
      contentDigest: version.sha256,
      audience: parsed.audience,
    },
  })
  return { versionId: version.id, reviewState: 'PUBLISHED', audience: parsed.audience }
}
export async function withdraw(tx: Tx, s: Scope, actor: string, req: Request) {
  const { version, caps } = await target(tx, s, uuid(req.params.file))
  check(caps.actions.includes('PUBLISH'), 403, '没有知识发布权限')
  check(await grant(tx, s, actor, version.document.base.departmentId), 403, '未获得发布授权')
  check(version.document.currentVersionId === version.id, 409, '当前版本不是活动发布版本')
  const expected = ver(req.body?.expectedVersion ?? version.document.version)
  changed(
    (
      await tx.knowledgeDocument.updateMany({
        where: { id: version.documentId, version: expected },
        data: { version: { increment: 1 } },
      })
    ).count,
  )
  await tx.knowledgeDocumentVersion.update({
    where: { id: version.id },
    data: { reviewState: 'WITHDRAWN' },
  })
  await tx.knowledgeDocument.update({
    where: { id: version.documentId },
    data: { currentVersionId: null },
  })
  await tx.knowledgeBase.update({
    where: { id: version.document.baseId },
    data: { accessVersion: { increment: 1 } },
  })
  await tx.knowledgeReview.create({
    data: {
      versionId: version.id,
      reviewerId: actor,
      action: 'WITHDRAWN',
      contentDigest: version.sha256,
      audience: version.audience,
    },
  })
  return { versionId: version.id, reviewState: 'WITHDRAWN' }
}

export async function grants(tx: Tx, s: Scope, req: Request) {
  check(s.role === 'SUPER_ADMIN', 403, '只有超级管理员可以管理审核授权')
  return tx.knowledgeReviewerGrant.findMany({
    where: {
      hospitalId: s.hospitalId,
      ...(req.query.active === '1' ? { revokedAt: null, validUntil: { gt: now() } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    include: {
      user: { select: { login: true, name: true, role: true } },
      department: { select: { name: true } },
    },
  })
}
export async function addGrant(tx: Tx, s: Scope, actor: string, req: Request) {
  check(s.role === 'SUPER_ADMIN', 403, '只有超级管理员可以管理审核授权')
  const b = req.body ?? {}
  fields(b, 'userId', 'departmentId', 'specialty', 'validFrom', 'validUntil')
  const validFrom = date(b.validFrom, true)!,
    validUntil = date(b.validUntil, true)!
  check(validUntil > validFrom, 400, '授权结束时间必须晚于开始时间')
  const user = found(
    await tx.user.findFirst({
      where: {
        id: uuid(b.userId),
        active: true,
        role: { in: ['SUPER_ADMIN', 'DEPARTMENT_DIRECTOR', 'DOCTOR', 'NURSE'] },
        OR: [
          { role: 'SUPER_ADMIN' },
          { members: { some: { active: true, department: { hospitalId: s.hospitalId } } } },
        ],
      },
    }),
  )
  const departmentId = b.departmentId ? uuid(b.departmentId) : null
  if (departmentId)
    found(
      await tx.department.findFirst({
        where: { id: departmentId, hospitalId: s.hospitalId, active: true },
      }),
    )
  return tx.knowledgeReviewerGrant.create({
    data: {
      hospitalId: s.hospitalId,
      departmentId,
      userId: user.id,
      specialty: str(b.specialty, 120),
      approvedBy: actor,
      validFrom,
      validUntil,
    },
  })
}
export async function revokeGrant(tx: Tx, s: Scope, req: Request) {
  check(s.role === 'SUPER_ADMIN', 403, '只有超级管理员可以管理审核授权')
  const id = uuid(req.params.grant)
  const row = found(
    await tx.knowledgeReviewerGrant.findUnique({ where: { id, hospitalId: s.hospitalId } }),
  )
  return tx.knowledgeReviewerGrant.update({
    where: { id: row.id },
    data: { revokedAt: now(), version: { increment: 1 } },
  })
}
