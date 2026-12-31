import { randomUUID } from 'node:crypto'
import { beginUsage, recordUsage } from './usage'
import type { Request } from 'express'
import type {
  Prisma,
  KnowledgeType,
  KnowledgeMessage,
  KnowledgeCitation,
  KnowledgeModelConfig,
} from '@prisma/client'
import { check, fields, found, str, ver, changed, type Tx } from '../operations/access'
import { capabilities, requireQA, type Scope } from './policy'
import { published, readable, visible } from './catalog'
import { uuid } from './catalog'

// 历史回答可能拼接多个库的原文，所有引用都必须仍是有权限的现行发布版本。
function liveMessage(s: Scope): Prisma.KnowledgeMessageWhereInput {
  return {
    citations: {
      every: {
        version: {
          is: {
            ...published(s),
            publishedBy: {
              is: {
                deletedAt: null,
                base: { is: { AND: [visible(s, false), visible(s, false, 'ASK')] } },
              },
            },
          },
        },
      },
    },
  }
}

const maxHits = 8
const terms = (value: string) => {
  const source = value.toLowerCase()
  const result = new Set<string>()
  for (const run of source.match(/[\p{Script=Han}]+/giu) ?? []) {
    if (run.length < 2) result.add(run)
    for (let i = 0; i < run.length - 1; i++) result.add(run.slice(i, i + 2))
  }
  for (const word of source.match(/[a-z0-9][a-z0-9_-]{2,}/giu) ?? []) result.add(word)
  return Array.from(result).slice(0, 32)
}

function ids(value: unknown) {
  check(Array.isArray(value), 400, '请选择至少一个知识库')
  const result = Array.from(new Set(value.map((item) => uuid(item))))
  check(result.length > 0 && result.length <= 8, 400, '知识库范围最多选择 8 个')
  return result
}

function modelIds(value: unknown) {
  check(Array.isArray(value), 400, '请以数组配置知识库范围')
  const result = Array.from(new Set(value.map((item) => uuid(item))))
  check(result.length <= 8, 400, '知识库范围最多选择 8 个')
  return result
}

async function scopeBases(tx: Tx, s: Scope, value: unknown) {
  const baseIds = ids(value)
  for (const id of baseIds) {
    const cap = await capabilities(tx, s, id)
    check(cap.actions.includes('ASK'), 403, '没有该知识库的问答权限')
  }
  return baseIds
}

async function retrieve(tx: Tx, s: Scope, baseIds: string[], question: string) {
  const rows = await tx.knowledgeChunk.findMany({
    where: {
      version: {
        is: {
          ...published(s),
          document: { is: { baseId: { in: baseIds }, deletedAt: null } },
        },
      },
    },
    select: {
      id: true,
      generation: true,
      ordinal: true,
      heading: true,
      pageNo: true,
      text: true,
      keywords: true,
      version: {
        select: {
          id: true,
          revision: true,
          activeGeneration: true,
          document: { select: { id: true, title: true, baseId: true, currentVersionId: true } },
        },
      },
    },
    take: 1200,
  })
  const queryTerms = terms(question)
  const ranked = rows
    .filter(
      (row) =>
        row.generation === row.version.activeGeneration &&
        row.version.document.currentVersionId === row.version.id,
    )
    .map((row) => {
      const haystack = row.text.toLowerCase()
      const keywordText = row.keywords.toLowerCase()
      const score = queryTerms.reduce(
        (total, term) =>
          total +
          (haystack.match(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'))?.length ??
            0) *
            3 +
          (keywordText.includes(term) ? 2 : 0),
        0,
      )
      return { row, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.row.ordinal - b.row.ordinal)
    .slice(0, maxHits)
  return ranked.map(({ row, score }, index) => ({
    chunkId: row.id,
    versionId: row.version.id,
    generation: row.generation,
    rank: index + 1,
    score,
    locator: [row.version.document.title, row.heading, row.pageNo ? '第' + row.pageNo + '页' : '']
      .filter(Boolean)
      .join(' / '),
    excerpt: row.text.replace(/\s+/g, ' ').slice(0, 360),
    documentId: row.version.document.id,
    baseId: row.version.document.baseId,
    revision: row.version.revision,
  }))
}

function ownerWhere(s: Scope, actor: string) {
  return s.role ? { userId: actor } : { patientId: actor }
}

async function conversation(tx: Tx, s: Scope, actor: string, id: string) {
  const row = found(
    await tx.knowledgeConversation.findFirst({
      where: { id: uuid(id), hospitalId: s.hospitalId, deletedAt: null, ...ownerWhere(s, actor) },
    }),
  )
  return row
}

function publicMessage(row: KnowledgeMessage & { citations: KnowledgeCitation[] }) {
  return {
    id: row.id,
    conversationId: row.conversationId,
    sender: row.sender,
    state: row.state,
    body: row.body,
    createdAt: row.createdAt,
    citations:
      row.citations.map((item) => ({
        id: item.id,
        chunkId: item.chunkId,
        versionId: item.versionId,
        generation: item.generation,
        locator: item.locator,
        rank: item.rank,
        excerpt: item.excerpt,
      })) ?? [],
  }
}

export async function search(tx: Tx, s: Scope, req: Request) {
  const start = Date.now()
  const b = req.body ?? {}
  fields(b, 'question', 'baseIds', 'limit')
  const question = str(b.question, 1000)
  const baseIds = await scopeBases(tx, s, b.baseIds)
  await beginUsage(req, tx, s, baseIds, start, 'SEARCH')
  const hits = await retrieve(tx, s, baseIds, question)
  await recordUsage(tx, s, baseIds, start, {
    purpose: 'SEARCH',
    result: hits.length ? 'HIT' : 'MISS',
  })
  return {
    question,
    mode: 'KEYWORD',
    total: hits.length,
    items: hits,
  }
}

export async function createConversation(tx: Tx, s: Scope, actor: string, req: Request) {
  const b = req.body ?? {}
  fields(b, 'title', 'baseIds')
  const baseIds = await scopeBases(tx, s, b.baseIds)
  const title = str(b.title ?? '新会话', 80)
  const row = await tx.knowledgeConversation.create({
    data: { hospitalId: s.hospitalId, ...ownerWhere(s, actor), baseIds, title },
  })
  return { id: row.id, title: row.title, baseIds, createdAt: row.createdAt }
}

async function localConfig(tx: Tx, hospitalId: string) {
  return tx.knowledgeModelConfig.upsert({
    where: {
      hospitalId_purpose_provider_model_revision: {
        hospitalId,
        purpose: 'CHAT',
        provider: 'local',
        model: 'hos-local-chat',
        revision: '1',
      },
    },
    update: {},
    create: {
      hospitalId,
      purpose: 'CHAT',
      provider: 'local',
      model: 'hos-local-chat',
      revision: '1',
      dimensions: 0,
      enabled: true,
      outboundPolicy: 'DENY',
    },
  })
}

function answer(question: string, hits: Awaited<ReturnType<typeof retrieve>>) {
  if (!hits.length)
    return '在当前已发布且有权限的知识库中没有找到足够依据，暂不生成推测性答案。请更换关键词，或联系管理员发布相关文档。'
  return [
    '根据当前已发布知识库内容，和“' + question + '”相关的信息如下：',
    ...hits.slice(0, 5).map((hit, index) => `${index + 1}. ${hit.excerpt}`),
    '',
    '以上内容均附带原文定位。涉及医疗或收费执行时，请以医院正式业务流程和授权人员确认结果为准。',
  ].join('\n')
}

export async function ask(tx: Tx, s: Scope, actor: string, req: Request) {
  requireQA()
  const start = Date.now()
  const b = req.body ?? {}
  fields(b, 'question', 'baseIds', 'requestId')
  const question = str(b.question, 1000)
  const chat = await conversation(tx, s, actor, String(req.params.conversation ?? ''))
  const baseIds = ids(b.baseIds ?? chat.baseIds)
  const existing = b.requestId
    ? await tx.knowledgeMessage.findUnique({
        where: { requestId: str(b.requestId, 120) },
        include: { citations: true },
      })
    : null
  await scopeBases(tx, s, baseIds)
  if (existing) {
    check(existing.conversationId === chat.id, 409, '请求编号已用于其他会话')
    check(
      await tx.knowledgeMessage.count({ where: { id: existing.id, ...liveMessage(s) } }),
      403,
      '引用已失效或无权访问',
    )
    return publicMessage(existing)
  }
  const requestId = b.requestId ? str(b.requestId, 120) : req.get('x-request-id') || randomUUID()
  const usage = await beginUsage(req, tx, s, baseIds, start, 'CHAT', {
    id: chat.id,
    key: requestId,
  })
  const hits = await retrieve(tx, s, baseIds, question)
  const config = await localConfig(tx, s.hospitalId)
  check(config.enabled, 503, '本地问答模型已停用，请使用文档检索')
  const allowed = modelIds(config.baseIds)
  check(
    !allowed.length || baseIds.every((id) => allowed.includes(id)),
    403,
    '模型未授权用于所选知识库',
  )
  const row = await tx.knowledgeMessage.create({
    data: {
      conversationId: chat.id,
      requestId,
      sender: 'ASSISTANT',
      state: 'COMPLETED',
      body: answer(question, hits),
      modelRevisionId: config.id,
      citations: {
        create: hits.map((hit) => ({
          chunkId: hit.chunkId,
          versionId: hit.versionId,
          generation: hit.generation,
          locator: hit.locator,
          rank: hit.rank,
          excerpt: hit.excerpt,
        })),
      },
    },
    include: { citations: true },
  })
  await recordUsage(tx, s, baseIds, start, {
    ...usage,
    result: hits.length ? 'HIT' : 'MISS',
    messageId: row.id,
    model: config.model,
    priceRevision: 'local-free-v1',
    costMicros: 0n,
  })
  return {
    ...publicMessage(row),
    model: { provider: config.provider, model: config.model, revision: config.revision },
  }
}

function pageQuery(query: Request['query']) {
  const page = query.page === undefined ? 1 : Number(query.page)
  const pageSize = query.pageSize === undefined ? 10 : Number(query.pageSize)
  check(Number.isInteger(page) && page >= 1 && page <= 100000, 400, '页码无效')
  check(Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 50, 400, '每页数量无效')
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize }
}

export async function conversations(tx: Tx, s: Scope, actor: string, req: Request) {
  fields(req.query, 'page', 'pageSize')
  const paging = pageQuery(req.query)
  const where = { hospitalId: s.hospitalId, deletedAt: null, ...ownerWhere(s, actor) }
  const [total, rows] = await Promise.all([
    tx.knowledgeConversation.count({ where }),
    tx.knowledgeConversation.findMany({
      where,
      skip: paging.skip,
      take: paging.take,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: {
        _count: { select: { messages: { where: liveMessage(s) } } },
        messages: {
          where: liveMessage(s),
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { body: true, state: true, createdAt: true },
        },
      },
    }),
  ])
  return {
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      baseIds: row.baseIds,
      messageCount: row._count.messages,
      updatedAt: row.updatedAt,
      latest: row.messages[0] ?? null,
    })),
    total,
    page: paging.page,
    pageSize: paging.pageSize,
  }
}

export async function conversationMessages(tx: Tx, s: Scope, actor: string, req: Request) {
  fields(req.query, 'page', 'pageSize')
  const paging = pageQuery(req.query)
  const chat = await conversation(tx, s, actor, String(req.params.conversation ?? ''))
  const where = { conversationId: chat.id, ...liveMessage(s) }
  const [total, rows] = await Promise.all([
    tx.knowledgeMessage.count({ where }),
    tx.knowledgeMessage.findMany({
      where,
      skip: paging.skip,
      take: paging.take,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { citations: { orderBy: { rank: 'asc' } } },
    }),
  ])
  return { items: rows.map(publicMessage), total, page: paging.page, pageSize: paging.pageSize }
}

export async function removeConversation(tx: Tx, s: Scope, actor: string, req: Request) {
  const chat = await conversation(tx, s, actor, String(req.params.conversation ?? ''))
  await tx.knowledgeConversation.update({ where: { id: chat.id }, data: { deletedAt: new Date() } })
  return { ok: true, id: chat.id }
}

export async function stopMessage(tx: Tx, s: Scope, actor: string, req: Request) {
  const chat = await conversation(tx, s, actor, String(req.params.conversation ?? ''))
  const row = found(
    await tx.knowledgeMessage.findFirst({
      where: { id: uuid(req.params.message), conversationId: chat.id, ...liveMessage(s) },
      include: { citations: true },
    }),
  )
  if (row.state === 'GENERATING' || row.state === 'QUEUED') {
    const stopped = await tx.knowledgeMessage.update({
      where: { id: row.id },
      data: { state: 'STOPPED' },
      include: { citations: true },
    })
    await recordUsage(tx, s, ids(chat.baseIds), Date.now(), {
      purpose: 'CHAT',
      result: 'STOPPED',
      messageId: row.id,
    })
    return { ...publicMessage(stopped), stopped: true }
  }
  return { ...publicMessage(row), stopped: false }
}

async function accessibleDocument(tx: Tx, s: Scope, id: string) {
  const doc = found(
    await tx.knowledgeDocument.findFirst({
      where: {
        id: uuid(id),
        deletedAt: null,
        base: { hospitalId: s.hospitalId },
        current: { is: published(s) },
      },
      select: { id: true, title: true, baseId: true },
    }),
  )
  const cap = await capabilities(tx, s, doc.baseId)
  check(cap.actions.includes('READ'), 403, '没有该知识库的阅读权限')
  return doc
}

export async function favorites(tx: Tx, s: Scope, actor: string, req: Request) {
  fields(req.query, 'page', 'pageSize')
  const paging = pageQuery(req.query)
  const where = {
    hospitalId: s.hospitalId,
    ...ownerWhere(s, actor),
    OR: [
      { targetType: 'DOCUMENT', document: { is: readable(s) } },
      {
        targetType: 'MESSAGE',
        message: { ...liveMessage(s), conversation: { deletedAt: null, ...ownerWhere(s, actor) } },
      },
    ],
  }
  const [total, rows] = await Promise.all([
    tx.knowledgeFavorite.count({ where }),
    tx.knowledgeFavorite.findMany({
      where,
      skip: paging.skip,
      take: paging.take,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        message: { select: { id: true, body: true, state: true, conversationId: true } },
        document: { select: { id: true, title: true, baseId: true } },
      },
    }),
  ])
  return { items: rows, total, page: paging.page, pageSize: paging.pageSize }
}

export async function addFavorite(tx: Tx, s: Scope, actor: string, req: Request) {
  const b = req.body ?? {}
  fields(b, 'targetType', 'messageId', 'documentId')
  const targetType = String(b.targetType).toUpperCase()
  check(['MESSAGE', 'DOCUMENT'].includes(targetType), 400, '收藏类型无效')
  let messageId: string | undefined
  let documentId: string | undefined
  let title = ''
  if (targetType === 'MESSAGE') {
    messageId = uuid(b.messageId)
    const row = found(
      await tx.knowledgeMessage.findFirst({
        where: {
          id: messageId,
          ...liveMessage(s),
          conversation: { hospitalId: s.hospitalId, deletedAt: null, ...ownerWhere(s, actor) },
        },
        select: { id: true, body: true },
      }),
    )
    title = row.body.slice(0, 80)
  } else {
    documentId = uuid(b.documentId)
    const row = await accessibleDocument(tx, s, documentId)
    title = row.title
  }
  const where = {
    hospitalId: s.hospitalId,
    ...ownerWhere(s, actor),
    targetType,
    messageId,
    documentId,
  }
  const existing = await tx.knowledgeFavorite.findFirst({ where })
  if (existing) return existing
  return tx.knowledgeFavorite.create({
    data: {
      hospitalId: s.hospitalId,
      ...ownerWhere(s, actor),
      targetType,
      messageId,
      documentId,
      title,
    },
  })
}

export async function removeFavorite(tx: Tx, s: Scope, actor: string, req: Request) {
  const row = found(
    await tx.knowledgeFavorite.findFirst({
      where: { id: uuid(req.params.favorite), hospitalId: s.hospitalId, ...ownerWhere(s, actor) },
    }),
  )
  await tx.knowledgeFavorite.delete({ where: { id: row.id } })
  return { ok: true, id: row.id }
}

export async function feedback(tx: Tx, s: Scope, actor: string, req: Request) {
  const b = req.body ?? {}
  fields(b, 'rating', 'comment')
  const rating = String(b.rating).toUpperCase()
  check(['HELPFUL', 'NOT_HELPFUL'].includes(rating), 400, '反馈类型无效')
  const chat = await conversation(tx, s, actor, String(req.params.conversation ?? ''))
  const messageId = uuid(req.params.message)
  const row = found(
    await tx.knowledgeMessage.findFirst({
      where: { id: messageId, conversationId: chat.id, ...liveMessage(s) },
      select: { id: true },
    }),
  )
  const comment = b.comment === undefined ? '' : str(b.comment, 500, true)
  const existing = await tx.knowledgeFeedback.findFirst({
    where: { messageId: row.id, ...ownerWhere(s, actor) },
  })
  const result = existing
    ? await tx.knowledgeFeedback.update({ where: { id: existing.id }, data: { rating, comment } })
    : await tx.knowledgeFeedback.create({
        data: {
          hospitalId: s.hospitalId,
          ...ownerWhere(s, actor),
          messageId: row.id,
          rating,
          comment,
        },
      })
  return {
    id: result.id,
    rating: result.rating,
    comment: result.comment,
    updatedAt: result.updatedAt,
  }
}

const lookupTypes = [
  'HOSPITAL',
  'DEPARTMENT',
  'MEDICAL',
  'NURSING',
  'BILLING',
  'PATIENT_SERVICE',
] as const
const lookupRoleKinds: Record<string, readonly string[]> = {
  SUPER_ADMIN: lookupTypes,
  DEPARTMENT_DIRECTOR: ['HOSPITAL', 'DEPARTMENT'],
  DOCTOR: ['MEDICAL'],
  NURSE: ['NURSING'],
  CASHIER: ['BILLING'],
}

function checkLookupKind(s: Scope, kind: string) {
  if (s.role)
    check(lookupRoleKinds[s.role]?.includes(kind) === true, 403, '当前角色不能查询此业务类型')
  else check(kind === 'PATIENT_SERVICE', 403, '患者只能查询公开服务知识')
}

async function lookupBases(tx: Tx, s: Scope, kind: string) {
  check(lookupTypes.includes(kind as (typeof lookupTypes)[number]), 400, '查询类型无效')
  checkLookupKind(s, kind)
  const rows = await tx.knowledgeBase.findMany({
    where: {
      hospitalId: s.hospitalId,
      active: true,
      type: kind as KnowledgeType,
      AND: [visible(s, false), visible(s, false, 'ASK')],
    },
    select: { id: true },
    orderBy: [{ departmentId: 'asc' }, { updatedAt: 'desc' }],
    take: 8,
  })
  return rows.map((row) => row.id)
}

export async function lookup(tx: Tx, s: Scope, req: Request) {
  requireQA()
  const b = req.body ?? {}
  fields(b, 'question', 'baseIds', 'limit', 'context')
  const kind = String(req.params.kind ?? '').toUpperCase()
  check(lookupTypes.includes(kind as (typeof lookupTypes)[number]), 400, '查询类型无效')
  const question = str(b.question, 1000)
  const baseIds =
    b.baseIds === undefined ? await lookupBases(tx, s, kind) : await scopeBases(tx, s, b.baseIds)
  if (b.baseIds !== undefined) {
    const valid = await tx.knowledgeBase.findMany({
      where: {
        id: { in: baseIds },
        hospitalId: s.hospitalId,
        active: true,
        type: kind as KnowledgeType,
      },
      select: { id: true },
    })
    check(valid.length === baseIds.length, 403, '知识库不属于当前业务类型')
    checkLookupKind(s, kind)
  }
  check(baseIds.length > 0, 403, '当前角色没有可用的知识查询范围')
  const start = Date.now()
  await beginUsage(req, tx, s, baseIds, start, 'LOOKUP')
  const hits = await retrieve(tx, s, baseIds, question)
  const limit = b.limit === undefined ? 5 : Number(b.limit)
  check(Number.isInteger(limit) && limit >= 1 && limit <= 8, 400, '返回数量无效')
  const selected = hits.slice(0, limit)
  const context = b.context === undefined ? {} : b.context
  fields(context, 'departmentId', 'page', 'patientNo', 'encounterId', 'orderId', 'registrationNo')
  await recordUsage(tx, s, baseIds, start, {
    purpose: 'LOOKUP',
    result: selected.length ? 'HIT' : 'MISS',
  })
  return {
    kind,
    readOnly: true,
    context,
    answer: answer(question, selected),
    citations: selected,
    sources: baseIds,
    mode: 'KEYWORD',
  }
}

function admin(s: Scope) {
  check(s.role === 'SUPER_ADMIN', 403, '只有超级管理员可以配置模型')
}
function modelView(row: KnowledgeModelConfig) {
  return {
    id: row.id,
    purpose: row.purpose,
    provider: row.provider,
    model: row.model,
    revision: row.revision,
    dimensions: row.dimensions,
    outboundPolicy: row.outboundPolicy,
    baseIds: row.baseIds,
    budget: row.budget,
    enabled: row.enabled,
    version: row.version,
  }
}

export async function models(tx: Tx, s: Scope, req: Request) {
  admin(s)
  fields(req.query, 'purpose')
  const purpose = req.query.purpose === undefined ? undefined : str(req.query.purpose, 30)
  check(!purpose || ['CHAT', 'EMBEDDING'].includes(purpose), 400, '模型用途无效')
  const rows = await tx.knowledgeModelConfig.findMany({
    where: { hospitalId: s.hospitalId, ...(purpose ? { purpose } : {}) },
    orderBy: [{ purpose: 'asc' }, { version: 'desc' }],
  })
  return { items: rows.map(modelView) }
}

export async function saveModel(tx: Tx, s: Scope, req: Request) {
  admin(s)
  const b = req.body ?? {}
  fields(
    b,
    'provider',
    'model',
    'revision',
    'dimensions',
    'secretRef',
    'outboundPolicy',
    'baseIds',
    'budget',
    'enabled',
    'expectedVersion',
  )
  const purpose = String(req.params.purpose).toUpperCase()
  check(['CHAT', 'EMBEDDING'].includes(purpose), 400, '模型用途无效')
  const provider = str(b.provider, 40)
  const model = str(b.model, 120)
  const revision = str(b.revision, 40)
  const dimensions = b.dimensions === undefined ? 0 : b.dimensions
  check(
    typeof dimensions === 'number' &&
      Number.isSafeInteger(dimensions) &&
      dimensions >= 0 &&
      dimensions <= 4096,
    400,
    '模型维度无效',
  )
  const outboundPolicy = String(b.outboundPolicy ?? 'DENY').toUpperCase()
  check(['DENY', 'ALLOW'].includes(outboundPolicy), 400, '外发策略无效')
  const budget = b.budget === undefined ? 500 : b.budget
  check(
    typeof budget === 'number' && Number.isSafeInteger(budget) && budget >= 0 && budget <= 1000000,
    400,
    '预算无效',
  )
  const enabled = b.enabled === undefined ? false : b.enabled
  check(typeof enabled === 'boolean', 400, '启用状态无效')
  const baseIds = b.baseIds === undefined ? [] : modelIds(b.baseIds)
  const current = await tx.knowledgeModelConfig.findUnique({
    where: {
      hospitalId_purpose_provider_model_revision: {
        hospitalId: s.hospitalId,
        purpose,
        provider,
        model,
        revision,
      },
    },
  })
  if (current && b.expectedVersion !== undefined)
    changed(
      (
        await tx.knowledgeModelConfig.updateMany({
          where: { id: current.id, version: ver(b.expectedVersion) },
          data: { version: { increment: 1 } },
        })
      ).count,
    )
  const row = await tx.knowledgeModelConfig.upsert({
    where: {
      hospitalId_purpose_provider_model_revision: {
        hospitalId: s.hospitalId,
        purpose,
        provider,
        model,
        revision,
      },
    },
    update: {
      dimensions,
      outboundPolicy,
      baseIds,
      budget,
      enabled,
      ...(current && b.expectedVersion !== undefined ? {} : { version: { increment: 1 } }),
    },
    create: {
      hospitalId: s.hospitalId,
      purpose,
      provider,
      model,
      revision,
      dimensions,
      secretRef: b.secretRef === undefined ? null : str(b.secretRef, 160),
      outboundPolicy,
      baseIds,
      budget,
      enabled,
    },
  })
  return modelView(row)
}

export async function testModel(tx: Tx, s: Scope, req: Request) {
  admin(s)
  fields(req.body ?? {}, 'question')
  const purpose = String(req.params.purpose).toUpperCase()
  check(['CHAT', 'EMBEDDING'].includes(purpose), 400, '模型用途无效')
  const row = found(
    await tx.knowledgeModelConfig.findFirst({
      where: { hospitalId: s.hospitalId, purpose, enabled: true },
      orderBy: { version: 'desc' },
    }),
  )
  check(row.provider === 'local', 400, '首版只支持本地模拟模型，外部模型尚未接入')
  return {
    ok: true,
    purpose,
    provider: row.provider,
    model: row.model,
    revision: row.revision,
    externalCall: false,
    message: '本地模拟模型可用',
  }
}
