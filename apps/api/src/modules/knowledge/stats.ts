import type { Request } from 'express'
import type { KnowledgeType } from '@prisma/client'
import { check, fields, type Tx } from '../operations/access'
import { localDay, midnight } from '../operations/database'
import type { Scope } from './policy'
import { published } from './catalog'

const rate = (total: number, count: number) =>
  total ? Math.round((count * 10000) / total) / 100 : null

function modelUsage(model: string, priceRevision: string | null, purpose: string) {
  return {
    model,
    priceRevision,
    purpose,
    calls: 0,
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    unknownTokens: 0,
    pending: 0,
    cost: 0n,
  }
}

export async function stats(tx: Tx, s: Scope, req: Request, topicsOnly = false) {
  const admin = s.role === 'SUPER_ADMIN'
  check(
    s.actions.includes('STATS') && (admin || (s.role === 'DEPARTMENT_DIRECTOR' && s.departmentId)),
    403,
    '当前角色没有知识库统计权限',
  )
  fields(req.query, 'days')
  const period = req.query.days ?? '30'
  check(typeof period === 'string' && ['7', '30', '90'].includes(period), 400, '统计周期无效')
  const days = Number(period)
  const now = new Date()
  const since = new Date(+midnight(localDay(now)) - (days - 1) * 86400000)
  const daily = new Map(
    Array.from({ length: days }, (_, i) => {
      const date = localDay(new Date(+since + i * 86400000))
      return [date, { date, queries: 0, reads: 0, downloads: 0 }] as [
        string,
        { date: string; queries: number; reads: number; downloads: number },
      ]
    }),
  )
  const dept = { department: { is: { active: true, hospitalId: s.hospitalId } } }
  // 与 capabilities 的管理范围和显式拒绝规则一致，一次查询全部可统计的库。
  const bases = await tx.knowledgeBase.findMany({
    where: {
      hospitalId: s.hospitalId,
      ...(admin
        ? { OR: [{ departmentId: null }, dept] }
        : { ...dept, departmentId: s.departmentId }),
      permissions: {
        none: {
          subjectType: 'STAFF',
          roleCode: s.role,
          action: 'STATS',
          effect: 'DENY',
          OR: [{ departmentId: null }, { departmentId: s.departmentId }],
        },
      },
    },
    select: {
      id: true,
      name: true,
      type: true,
      active: true,
      _count: { select: { documents: { where: { deletedAt: null } } } },
    },
    orderBy: { id: 'asc' },
  })
  const ranking = new Map(
    bases.map(({ _count, ...base }) => [
      base.id,
      { ...base, documentCount: _count.documents, queryCount: 0, readCount: 0 },
    ]),
  )
  const types = new Map<KnowledgeType, number>()
  for (const base of bases) types.set(base.type, (types.get(base.type) ?? 0) + 1)
  const topics = new Map<KnowledgeType, { type: KnowledgeType; count: number; misses: number }>()
  const models = new Map<string, ReturnType<typeof modelUsage>>()
  const totals = {
    queryCount: 0,
    readCount: 0,
    downloadCount: 0,
    searchCount: 0,
    lookupCount: 0,
    hitCount: 0,
    missCount: 0,
    conflictCount: 0,
    stoppedCount: 0,
    timeoutCount: 0,
    failedCount: 0,
    helpful: 0,
    notHelpful: 0,
    callCount: 0,
    pendingPrice: 0,
  }
  let cost = 0n
  // 按逻辑请求倒序取最后一次结果，实际用量则累加每一次尝试。分页避免读取会话正文。
  let previous = ''
  let cursor: string | undefined
  while (bases.length) {
    const events = await tx.knowledgeUsageEvent.findMany({
      where: {
        hospitalId: s.hospitalId,
        ...(admin ? {} : { departmentId: s.departmentId }),
        createdAt: { gte: since, lte: now },
      },
      orderBy: [{ requestId: 'asc' }, { purpose: 'asc' }, { attempt: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: 500,
      include: {
        message: {
          select: { feedback: { where: { hospitalId: s.hospitalId }, select: { rating: true } } },
        },
      },
    })
    for (const e of events) {
      // 跨库请求必须全部在授权范围，避免从汇总推断被禁止的库。
      if (
        !Array.isArray(e.baseIds) ||
        !e.baseIds.length ||
        !e.baseIds.every((id) => typeof id === 'string' && ranking.has(id))
      )
        continue
      const selected = (e.baseIds as string[]).map((id) => ranking.get(id)!)
      if (e.model) {
        const key = JSON.stringify([e.model, e.priceRevision, e.purpose])
        const bucket = models.get(key) ?? modelUsage(e.model, e.priceRevision, e.purpose)
        models.set(key, bucket)
        totals.callCount++
        bucket.calls++
        bucket.durationMs += e.durationMs
        if (e.inputTokens === null || e.outputTokens === null) bucket.unknownTokens++
        bucket.inputTokens += e.inputTokens ?? 0
        bucket.outputTokens += e.outputTokens ?? 0
        if (e.costMicros === null || !e.priceRevision) {
          bucket.pending++
          totals.pendingPrice++
        } else {
          bucket.cost += e.costMicros
          cost += e.costMicros
        }
      }
      const key = e.requestId + ':' + e.purpose
      if (previous === key) continue
      previous = key
      const day = daily.get(localDay(e.createdAt))!
      if (e.purpose === 'PREVIEW' || e.purpose === 'DOWNLOAD') {
        if (e.result !== 'SUCCESS') continue
        if (e.purpose === 'PREVIEW') {
          day.reads++
          totals.readCount++
          for (const base of selected) base.readCount++
        } else {
          day.downloads++
          totals.downloadCount++
        }
        continue
      }
      if (e.purpose === 'EMBEDDING') continue
      if (e.purpose === 'CHAT') {
        day.queries++
        totals.queryCount++
        for (const base of selected) base.queryCount++
        for (const feedback of e.message?.feedback ?? []) {
          if (feedback.rating === 'HELPFUL') totals.helpful++
          if (feedback.rating === 'NOT_HELPFUL') totals.notHelpful++
        }
      } else if (e.purpose === 'LOOKUP') totals.lookupCount++
      else totals.searchCount++
      switch (e.result) {
        case 'HIT':
          totals.hitCount++
          break
        case 'MISS':
          totals.missCount++
          break
        case 'CONFLICT':
          totals.conflictCount++
          break
        case 'STOPPED':
          totals.stoppedCount++
          break
        case 'TIMEOUT':
          totals.timeoutCount++
          break
        case 'FAILED':
          totals.failedCount++
          break
      }
      if (['HIT', 'MISS', 'CONFLICT'].includes(e.result)) {
        for (const type of new Set(selected.map((b) => b.type))) {
          const topic = topics.get(type) ?? { type, count: 0, misses: 0 }
          topic.count++
          if (e.result === 'MISS') topic.misses++
          topics.set(type, topic)
        }
      }
    }
    if (events.length < 500) break
    cursor = events.at(-1)!.id
  }
  const threshold = Number(process.env.KNOWLEDGE_STATS_MIN_SAMPLE)
  const minimum = Number.isSafeInteger(threshold) && threshold >= 2 ? threshold : 5
  const report = {
    range: { days, from: since.toISOString(), to: now.toISOString() },
    minimum,
    topics: [...topics.values()]
      .filter((t) => t.count >= minimum)
      .map((t) => ({ ...t, misses: t.misses > 0 && t.misses < minimum ? null : t.misses }))
      .sort((a, b) => b.count - a.count),
  }
  if (topicsOnly) return report
  const doc = { baseId: { in: [...ranking.keys()] }, deletedAt: null }
  const [publishedCount, chunkCount, tasks] = await Promise.all([
    tx.knowledgeDocument.count({
      where: {
        ...doc,
        current: { is: { ...published(s, now), audience: { in: ['STAFF', 'PATIENT'] } } },
      },
    }),
    tx.knowledgeChunk.count({ where: { version: { document: doc } } }),
    tx.knowledgeTask.groupBy({
      by: ['status'],
      where: { hospitalId: s.hospitalId, indexVersion: { document: doc } },
      _count: { _all: true },
    }),
  ])
  const completed = totals.hitCount + totals.missCount + totals.conflictCount
  const feedbackCount = totals.helpful + totals.notHelpful
  const failures = totals.timeoutCount + totals.failedCount
  return {
    ...report,
    summary: {
      ...totals,
      baseCount: bases.length,
      activeBaseCount: bases.filter((b) => b.active).length,
      documentCount: bases.reduce((n, b) => n + b._count.documents, 0),
      publishedDocumentCount: publishedCount,
      chunkCount,
      feedbackCount,
      hitRate: rate(completed, totals.hitCount),
      satisfactionRate: rate(feedbackCount, totals.helpful),
      failureRate: rate(completed + failures, failures),
      costMicros: totals.pendingPrice ? null : cost.toString(),
    },
    models: [...models.values()].map(({ cost, ...row }) => ({
      ...row,
      costMicros: row.pending ? null : cost.toString(),
    })),
    byType: [...types].map(([type, count]) => ({ type, count })),
    daily: [...daily.values()],
    tasks: Object.fromEntries(tasks.map((t) => [t.status, t._count._all])),
    topBases: [...ranking.values()]
      .sort(
        (a, b) =>
          b.queryCount - a.queryCount ||
          b.readCount - a.readCount ||
          b.documentCount - a.documentCount,
      )
      .slice(0, 20),
  }
}
