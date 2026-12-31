import type { Request } from 'express'
import { check, fields, found, type Tx } from '../operations/access'
import { capabilities, type Scope } from './policy'
import { uuid } from './catalog'

export async function taskStatus(tx: Tx, s: Scope, id: string) {
  const task = found(
    await tx.knowledgeTask.findUnique({
      where: { id },
      include: { indexVersion: { include: { document: true } } },
    }),
  )
  check(task.indexVersion, 404, '任务不存在或无权查看')
  const { actions } = await capabilities(tx, s, task.indexVersion.document.baseId)
  check(actions.includes('MANAGE'), 404, '任务不存在或无权查看')
  return task
}

export async function retryTask(tx: Tx, s: Scope, id: string) {
  const task = found(await tx.knowledgeTask.findUnique({ where: { id } }))
  check(task.kind === 'DOCUMENT_INDEX', 400, '该任务不支持重试')
  check(task.status === 'FAILED', 409, '当前任务无需重试')
  const version = found(
    await tx.knowledgeDocumentVersion.findUnique({
      where: { id: task.indexVersionId! },
      include: { document: true },
    }),
  )
  const { actions } = await capabilities(tx, s, version.document.baseId)
  check(actions.includes('MANAGE'), 403, '无权重试索引任务')
  await tx.knowledgeTask.update({
    where: { id },
    data: { status: 'PENDING', attempts: 0, progress: 0, errorCode: null, nextRunAt: new Date() },
  })
  return { id, status: 'PENDING' }
}

export async function reindex(tx: Tx, s: Scope, actor: string, req: Request) {
  const id = uuid(req.params.file)
  const version = found(
    await tx.knowledgeDocumentVersion.findUnique({ where: { id }, include: { document: true } }),
  )
  const { actions } = await capabilities(tx, s, version.document.baseId)
  check(
    actions.includes('MANAGE') || (actions.includes('CONTRIBUTE') && version.createdBy === actor),
    403,
    '无权重建此文档索引',
  )
  fields(req.body ?? {}, 'expectedVersion')
  const generation = version.activeGeneration + 1 || 1
  const dedupeKey = 'DOCUMENT_INDEX:' + id + ':' + generation
  const task = await tx.knowledgeTask.upsert({
    where: { dedupeKey },
    update: {},
    create: {
      hospitalId: s.hospitalId,
      targetId: id,
      indexVersionId: id,
      generation,
      dedupeKey,
      kind: 'DOCUMENT_INDEX',
    },
  })
  if (!version.activeGeneration)
    await tx.knowledgeDocumentVersion.update({ where: { id }, data: { processState: 'QUEUED' } })
  return { taskId: task.id, versionId: id, generation, processState: 'QUEUED' }
}
