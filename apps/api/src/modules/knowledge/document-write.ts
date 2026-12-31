import { randomUUID } from 'node:crypto'
import type { Request } from 'express'
import {
  check,
  changed,
  fields,
  found,
  str,
  ver,
  demo,
  type Context,
  type Tx,
} from '../operations/access'
import { submitOnce } from '../operations/operation-receipt'
import { capabilities, type Scope } from './policy'
import { uuid } from './catalog'
import { sum, putFiles, verifyFile, type Upload } from './files'
import { mayIdentifyPatient } from './privacy.cjs'

function date(value: unknown) {
  if (!value) return null
  const input = str(value, 40)
  check(
    /^\d{4}-\d\d-\d\d(?:T.+(?:Z|[+-]\d\d:\d\d))?$/.test(input) &&
      Number.isFinite(Date.parse(input)),
    400,
    '日期格式无效',
  )
  return new Date(input)
}
function metadata(req: Request) {
  const b: unknown = req.body
  fields(
    b,
    'title',
    'categoryId',
    'tagIds',
    'expectedVersion',
    'source',
    'summary',
    'sourceDate',
    'publisher',
    'sourceVersion',
    'reviewDueAt',
    'effectiveAt',
    'expiresAt',
  )
  check(
    !Object.values(b).some((x) => typeof x === 'string' && mayIdentifyPatient(x)),
    400,
    '标题或资料信息中可能含有患者身份信息，请先脱敏',
  )
  const effectiveAt = date(b.effectiveAt),
    expiresAt = date(b.expiresAt)
  check(!expiresAt || expiresAt > (effectiveAt ?? new Date()), 400, '失效时间须晚于生效时间')
  const info = {
    effectiveAt,
    expiresAt,
    sourceDate: date(b.sourceDate),
    reviewDueAt: date(b.reviewDueAt),
    source: str(b.source ?? '', 300, true),
    summary: str(b.summary ?? '', 1000, true),
    sourceVersion: str(b.sourceVersion ?? '', 80, true),
    publisher: str(b.publisher ?? '', 120, true),
  }
  const tags = str(b.tagIds ?? '', 1200, true)
  const tagIds = tags ? tags.split(',').map(uuid) : []
  check(tagIds.length <= 30 && new Set(tagIds).size === tagIds.length, 400, '标签重复或数量过多')
  if (req.params.document)
    check(
      b.title === undefined && b.categoryId === undefined && !tagIds.length,
      400,
      '更新版本不能改动文档归属',
    )
  return {
    info,
    tagIds,
    expected: req.params.document ? ver(Number(b.expectedVersion)) : null,
    title: req.params.document ? '' : str(b.title, 120),
    categoryId: req.params.document ? '' : uuid(b.categoryId),
  }
}
async function target(c: Context, s: Scope, req: Request) {
  const old = req.params.document
    ? found(await c.tx.knowledgeDocument.findUnique({ where: { id: uuid(req.params.document) } }))
    : null
  const baseId = old?.baseId ?? uuid(req.params.base)
  const { actions } = await capabilities(c.tx, s, baseId)
  check(actions.includes('CONTRIBUTE'), 403, '需要启用知识库并授予投稿权限')
  check(!old || (!old.deletedAt && old.createdBy === c.uid), 403, '仅作者可以更新未删除文档')
  const meta = metadata(req)
  if (!old) {
    check(
      await c.tx.knowledgeCategory.findFirst({ where: { baseId, id: meta.categoryId } }),
      400,
      '请选择当前知识库的分类',
    )
    if (meta.tagIds.length)
      check(
        (await c.tx.knowledgeTag.count({ where: { baseId, id: { in: meta.tagIds } } })) ===
          meta.tagIds.length,
        400,
        '标签不属于当前知识库',
      )
  }
  return { baseId, old, ...meta }
}
// 预先登记补偿任务，主事务提交时同步撤销。进程中断也不会丢失待清理对象的定位信息。
export async function prepare(c: Context, s: Scope, req: Request, file: Upload) {
  const { baseId, old } = await target(c, s, req)
  const format = verifyFile(file)
  const documentId = old?.id ?? randomUUID(),
    versionId = randomUUID()
  const key = [s.hospitalId, 'documents', baseId, documentId, versionId].join('/')
  if (!demo)
    await c.tx.knowledgeTask.create({
      data: {
        hospitalId: s.hospitalId,
        kind: 'FILE_CLEANUP',
        targetId: versionId,
        dedupeKey: 'FILE_CLEANUP:' + key,
        nextRunAt: new Date(Date.now() + 3600000),
      },
    })
  return { id: documentId, baseId, key, format, versionId, uid: c.uid }
}
export async function upload(
  c: Context,
  s: Scope,
  req: Request,
  file: Upload,
  preview: Buffer,
  prepared: Awaited<ReturnType<typeof prepare>>,
) {
  const { tx, uid } = c
  const { baseId, old, tagIds, categoryId, title, info, expected } = await target(c, s, req)
  const { id: documentId, versionId, key, format } = prepared
  check(prepared.uid === uid && baseId === prepared.baseId, 403)
  // 将文件指纹一并纳入幂等校验。回执只保存版本标识，重试仍重新检查投稿权限。
  req.body = { ...req.body, sha256: format.sha256, extension: format.extension }
  const ref = (await submitOnce(
    tx,
    req,
    ['知识文档', s.hospitalId, uid, c.departmentId, String(c.version), baseId, old?.id ?? '新增'],
    async () => {
      let revision = 1
      const duplicate = await tx.knowledgeDocumentVersion.findFirst({
        where: {
          sha256: format.sha256,
          createdBy: uid,
          document: { baseId, deletedAt: null, ...(old ? { id: old.id } : {}) },
        },
        select: { id: true },
      })
      check(
        !duplicate,
        409,
        old ? '该文档已存在内容相同的版本' : '您已在本库上传过相同文件，请查看我的投稿',
      )
      if (old) {
        changed(
          (
            await tx.knowledgeDocument.updateMany({
              where: { id: documentId, deletedAt: null, version: expected! },
              data: { version: { increment: 1 } },
            })
          ).count,
        )
        const previous = found(
          await tx.knowledgeDocumentVersion.findFirst({
            where: { documentId, isLatest: true },
            select: { revision: true, id: true },
          }),
        )
        await tx.knowledgeDocumentVersion.update({
          where: { id: previous.id },
          data: { isLatest: false },
        })
        revision = previous.revision + 1
      } else {
        await tx.knowledgeDocument.create({
          data: { id: documentId, baseId, categoryId, title, createdBy: uid },
        })
        if (tagIds.length)
          await tx.knowledgeDocumentTag.createMany({
            data: tagIds.map((tagId) => ({ baseId, documentId, tagId })),
          })
      }
      await putFiles(tx, key, file.buffer, preview)
      await tx.knowledgeDocumentVersion.create({
        data: {
          id: versionId,
          documentId,
          revision,
          objectKey: key,
          createdBy: uid,
          previewHash: sum(preview),
          ...format,
          ...info,
        },
      })
      await tx.knowledgeTask.create({
        data: {
          hospitalId: s.hospitalId,
          targetId: versionId,
          kind: 'DOCUMENT_INDEX',
          indexVersionId: versionId,
          dedupeKey: 'DOCUMENT_INDEX:' + versionId + ':1',
        },
      })
      return { id: versionId }
    },
  )) as { id: string }
  if (!demo)
    changed(
      (
        await tx.knowledgeTask.updateMany({
          where: { dedupeKey: 'FILE_CLEANUP:' + key, status: 'PENDING' },
          data: { status: 'SUCCEEDED', progress: 100 },
        })
      ).count,
    )
  const saved = found(
    await tx.knowledgeDocumentVersion.findFirst({
      where: { id: ref.id, createdBy: uid, document: { baseId, deletedAt: null } },
      select: { revision: true, documentId: true, processState: true },
    }),
  )
  const task = found(
    await tx.knowledgeTask.findUnique({
      where: { dedupeKey: 'DOCUMENT_INDEX:' + ref.id + ':1' },
      select: { id: true },
    }),
  )
  return {
    id: saved.documentId,
    versionId: ref.id,
    revision: saved.revision,
    taskId: task.id,
    processState: saved.processState,
  }
}
export async function changeDeletion(
  tx: Tx,
  s: Scope,
  uid: string,
  req: Request,
  restore: boolean,
) {
  const id = uuid(req.params.document)
  const row = found(await tx.knowledgeDocument.findUnique({ where: { id } }))
  const { actions } = await capabilities(tx, s, row.baseId)
  check(
    actions.includes('MANAGE') ||
      (row.createdBy === uid && actions.includes('CONTRIBUTE') && !row.currentVersionId),
    403,
    '无权更改此文档状态',
  )
  const b = req.body ?? {}
  fields(b, 'expectedVersion')
  const version = ver(b.expectedVersion ?? Number(req.get('if-match')?.replace(/^"(\d+)"$/, '$1')))
  check(!!row.deletedAt === restore, 409, '文档状态已变化，请刷新')
  changed(
    (
      await tx.knowledgeDocument.updateMany({
        where: { id, version },
        data: {
          deletedAt: restore ? null : new Date(),
          currentVersionId: null,
          version: { increment: 1 },
        },
      })
    ).count,
  )
  if (restore) {
    const latest = found(
      await tx.knowledgeDocumentVersion.findFirst({
        where: { documentId: id },
        orderBy: { revision: 'desc' },
      }),
    )
    await tx.knowledgeDocumentVersion.update({
      where: { id: latest.id },
      data: { reviewState: 'DRAFT' },
    })
  } else
    await tx.knowledgeDocumentVersion.updateMany({
      where: { documentId: id, reviewState: { in: ['PUBLISHED', 'APPROVED', 'IN_REVIEW'] } },
      data: { reviewState: 'WITHDRAWN' },
    })
  await tx.knowledgeBase.update({
    where: { id: row.baseId },
    data: { accessVersion: { increment: 1 } },
  })
  return { id, version: version + 1 }
}
