import type { Prisma } from '@prisma/client'
import type { Request, Response } from 'express'
import { check, fields, found, str, type Tx } from '../operations/access'
import { capabilities, type Scope } from './policy'
import { published, readable, requireEnabled, uuid, visible } from './catalog'
import { readFile } from './files'
import { recordUsage } from './usage'

const meta = {
  id: true,
  revision: true,
  bytes: true,
  extension: true,
  createdAt: true,
  summary: true,
  source: true,
  effectiveAt: true,
  expiresAt: true,
  publisher: true,
  sourceVersion: true,
  reviewDueAt: true,
  sourceDate: true,
  reviewState: true,
  processState: true,
  activeGeneration: true,
  publishedAt: true,
} satisfies Prisma.KnowledgeDocumentVersionSelect
const details = {
  id: true,
  title: true,
  category: { select: { name: true } },
  tags: { select: { tag: { select: { name: true } } } },
} satisfies Prisma.KnowledgeDocumentSelect

function paging(q: Request['query']) {
  const page = Number(q.page ?? 1),
    pageSize = Number(q.pageSize ?? 12)
  check(
    Number.isSafeInteger(page) &&
      page > 0 &&
      page <= 1000000 &&
      Number.isSafeInteger(pageSize) &&
      pageSize > 0 &&
      pageSize <= 100,
  )
  return { take: pageSize, skip: (page - 1) * pageSize, page, pageSize }
}
export async function documents(tx: Tx, s: Scope, actor: string, req: Request) {
  requireEnabled()
  const q = req.query
  fields(q, 'baseId', 'page', 'pageSize', 'q', 'categoryId', 'tagId', 'state', 'view')
  const { take, skip, page, pageSize } = paging(q)
  const baseId = uuid(q.baseId)
  const { actions } = await capabilities(tx, s, baseId)
  const manage = actions.includes('MANAGE')
  const contribute = actions.includes('CONTRIBUTE')
  const view = q.view ?? 'published'
  check(['published', 'mine', 'trash', 'manage'].includes(String(view)) && typeof view === 'string')
  const publicView = view === 'published'
  const trash = view === 'trash'
  if (!publicView)
    check(
      s.role && (view === 'mine' ? contribute : view === 'manage' ? manage : manage || contribute),
      403,
      '无权查看文档管理列表',
    )
  const term = str(q.q ?? '', 120, true)
  const where: Prisma.KnowledgeDocumentWhereInput = {
    baseId,
    deletedAt: trash ? { not: null } : null,
    ...(publicView ? readable(s) : view === 'mine' || !manage ? { createdBy: actor } : {}),
    ...(term ? { title: { contains: term.replace(/[\\%_]/g, '\\$&') } } : {}),
    ...(q.categoryId ? { categoryId: uuid(q.categoryId) } : {}),
    ...(q.tagId ? { tags: { some: { tagId: uuid(q.tagId) } } } : {}),
  }
  if (q.state) {
    const state = str(q.state)
    check(['QUEUED', 'PARSING', 'INDEXING', 'READY', 'FAILED'].includes(state))
    if (publicView) check(state === 'READY')
    else where.versions = { some: { processState: state, isLatest: true } }
  }
  const total = await tx.knowledgeDocument.count({ where })
  const docs = await tx.knowledgeDocument.findMany({
    where,
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    skip,
    take,
    select: {
      ...details,
      version: true,
      deletedAt: true,
      createdBy: true,
      currentVersionId: true,
      current: { select: meta },
      versions: { orderBy: { revision: 'desc' }, take: 1, select: meta },
    },
  })
  return {
    total,
    page,
    pageSize,
    items: docs.map((d) => {
      const owner = !!s.role && actor === d.createdBy && contribute
      const show = publicView ? d.current : d.versions[0]
      return {
        id: d.id,
        title: d.title,
        category: d.category.name,
        tags: d.tags.map((x) => x.tag.name),
        version: publicView ? undefined : d.version,
        deletedAt: d.deletedAt,
        file:
          publicView || owner
            ? show
            : {
                revision: show?.revision,
                processState: show?.processState,
                reviewState: show?.reviewState,
                extension: show?.extension,
              },
        canPreview: !trash && (publicView || owner),
        canDownload: !trash && (publicView || owner) && actions.includes('DOWNLOAD'),
        canUpdate: !publicView && !trash && owner,
        canSubmit:
          !publicView &&
          !trash &&
          owner &&
          ['DRAFT', 'REJECTED', 'WITHDRAWN'].includes(show?.reviewState ?? '') &&
          show?.processState === 'READY',
        canWithdraw: publicView && actions.includes('PUBLISH') && d.currentVersionId === show?.id,
        canDelete: !publicView && (manage || (owner && !d.currentVersionId)),
      }
    }),
  }
}
export async function versions(tx: Tx, s: Scope, actor: string, id: string) {
  requireEnabled()
  const doc = found(
    await tx.knowledgeDocument.findFirst({ where: { id: uuid(id), deletedAt: null } }),
  )
  const { actions } = await capabilities(tx, s, doc.baseId)
  check(
    s.role && actions.includes('CONTRIBUTE') && doc.createdBy === actor,
    404,
    '文档不存在或无权访问',
  )
  return {
    id: doc.id,
    items: await tx.knowledgeDocumentVersion.findMany({
      where: { documentId: id },
      orderBy: { revision: 'desc' },
      select: meta,
    }),
  }
}
function readScope(s: Scope, actor: string): Prisma.KnowledgeDocumentVersionWhereInput {
  const allowed: Prisma.KnowledgeDocumentVersionWhereInput[] = [
    { ...published(s), publishedBy: { is: { deletedAt: null, base: visible(s, false) } } },
  ]
  if (s.role)
    allowed.push({
      createdBy: actor,
      document: { deletedAt: null, createdBy: actor, base: visible(s, false, 'CONTRIBUTE') },
    })
  return { OR: allowed }
}

export async function reads(tx: Tx, s: Scope, actor: string, req: Request) {
  requireEnabled()
  const q = req.query
  fields(q, 'page', 'pageSize')
  const { skip, take, page, pageSize } = paging(q)
  const where: Prisma.KnowledgeReadWhereInput = {
    ...(s.role ? { userId: actor, departmentId: s.departmentId } : { patientId: actor }),
    version: { is: readScope(s, actor) },
  }
  const total = await tx.knowledgeRead.count({ where })
  const rows = await tx.knowledgeRead.findMany({
    where,
    take,
    skip,
    orderBy: [{ lastReadAt: 'desc' }, { id: 'asc' }],
    select: {
      lastReadAt: true,
      version: {
        select: { id: true, revision: true, document: { select: { baseId: true, title: true } } },
      },
    },
  })
  return {
    page,
    pageSize,
    total,
    items: rows.map((r) => ({
      ...r.version.document,
      versionId: r.version.id,
      revision: r.version.revision,
      lastReadAt: r.lastReadAt,
    })),
  }
}
export async function accessFile(tx: Tx, s: Scope, actor: string, req: Request, download: boolean) {
  const start = Date.now()
  requireEnabled()
  fields(req.query)
  const id = uuid(req.params.file)
  const file = found(
    await tx.knowledgeDocumentVersion.findFirst({
      where: { id, ...readScope(s, actor) },
      include: { document: { select: { title: true, baseId: true } } },
    }),
  )
  const { actions } = await capabilities(tx, s, file.document.baseId)
  if (download) check(actions.includes('DOWNLOAD'), 403, '该知识库未授予下载权限')
  const data = await readFile(
    tx,
    file.objectKey + (download ? '' : '.txt'),
    download ? file.sha256 : file.previewHash,
  )
  await recordUsage(tx, s, [file.document.baseId], start, {
    purpose: download ? 'DOWNLOAD' : 'PREVIEW',
    result: 'SUCCESS',
  })
  if (download)
    return {
      id,
      bytes: data,
      name: file.document.title + '-第' + file.revision + '版.' + file.extension,
    }
  const identity = s.role ? { userId: actor } : { patientId: actor }
  await tx.knowledgeRead.upsert({
    where: s.role
      ? { userId_versionId: { userId: actor, versionId: id } }
      : { patientId_versionId: { patientId: actor, versionId: id } },
    create: { ...identity, versionId: id, departmentId: s.departmentId },
    update: { departmentId: s.departmentId, lastReadAt: new Date() },
  })
  return { id, title: file.document.title, revision: file.revision, text: data.toString('utf8') }
}
export function attachment(res: Response, file: unknown) {
  const { bytes, name } = file as { bytes: Buffer; name: string }
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Disposition',
    "attachment; filename*=UTF-8''" +
      encodeURIComponent(name.replace(/[\\/:*?"<>|\r\n]/g, '_')).replaceAll("'", '%27'),
  )
  res.type('application/octet-stream').send(bytes)
}
