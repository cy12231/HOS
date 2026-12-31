import { useEffect, useState } from 'react'
import { request, ApiError } from '../api'
import type { Template } from './art'

export type Identity = {
  name: string
  role: string
  version: number
  csrf: string
  patient?: boolean
}
export type Option = { id: string; name: string }
export type Base = Option & {
  type: Template
  departmentId: string | null
  department: { name: string } | null
  description: string
  active: boolean
  tags: Option[]
  cover: Template
  version: number
  documentCount: number
}
export type Detail = Base & {
  categories: (Option & { parentId: string | null; sort: number })[]
  actions: string[]
}
export type Catalog = {
  facets?: Record<'categories' | 'tags', (Option & { base: { name: string } })[]>
  items: Base[]
  total: number
  page: number
  pageSize: number
  actions: string[]
  departments: Option[]
  departmentId: string | null
  canManage: boolean
}
export type KnowledgeStats = {
  range: { days: number; from: string; to: string }
  summary: {
    baseCount: number
    activeBaseCount: number
    documentCount: number
    publishedDocumentCount: number
    chunkCount: number
    readCount: number
    queryCount: number
    feedbackCount: number
    downloadCount: number
    searchCount: number
    lookupCount: number
    hitCount: number
    missCount: number
    conflictCount: number
    stoppedCount: number
    timeoutCount: number
    failedCount: number
    helpful: number
    notHelpful: number
    callCount: number
    pendingPrice: number
    costMicros: string | null
    hitRate: number | null
    satisfactionRate: number | null
    failureRate: number | null
  }
  minimum: number
  topics: { type: Template; count: number; misses: number | null }[]
  models: {
    model: string
    purpose: string
    priceRevision: string | null
    calls: number
    durationMs: number
    inputTokens: number
    outputTokens: number
    unknownTokens: number
    pending: number
    costMicros: string | null
  }[]
  byType: { type: Template; count: number }[]
  daily: { date: string; queries: number; reads: number; downloads: number }[]
  tasks: Record<string, number>
  topBases: {
    id: string
    name: string
    type: Template
    active: boolean
    documentCount: number
    queryCount: number
    readCount: number
  }[]
}
export type Editor = {
  kind:
    | '新建知识库'
    | '编辑知识库'
    | '角色授权'
    | '启用知识库'
    | '停用知识库'
    | '新增标签'
    | '编辑标签'
    | '删除标签'
    | '新增分类'
    | '编辑分类'
    | '删除分类'
  itemId?: string
}
export function message(e: unknown) {
  return e instanceof ApiError ? e.message : '操作失败，请稍后重试'
}
export function useLoad<T>(who: Identity, path: string, revision: number) {
  const { csrf, version, patient } = who
  const url = (patient ? '/patient' : '') + '/knowledge' + path
  const [state, set] = useState<{ url: string; revision: number; data?: T; error?: string }>()
  useEffect(() => {
    if (!path) return
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      const c = new AbortController()
      controller = c
      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(15000)])
      void request<T>(url, { csrf, version }, 'GET', undefined, signal)
        .then((data) => {
          if (!c.signal.aborted) set({ url, revision, data })
        })
        .catch((e) => {
          if (!c.signal.aborted) set({ url, revision, error: message(e) })
        })
    }
    load()
    const refresh = () => {
      if (!document.hidden) load()
    }
    const timer = setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    let channel: BroadcastChannel | undefined
    try {
      channel = new BroadcastChannel('hos.knowledge')
    } catch {
      // 浏览器禁用跨标签页通讯时，仍由聚焦及定时刷新复核权限。
    }
    if (channel) channel.onmessage = load
    return () => {
      controller?.abort()
      clearInterval(timer)
      channel?.close()
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [url, path, csrf, version, revision])
  return state?.url === url && state.revision === revision
    ? state
    : { data: undefined, error: undefined }
}
export function tree(nodes: Detail['categories']) {
  const groups = new Map<string | null, Detail['categories']>()
  for (const n of nodes) groups.set(n.parentId, [...(groups.get(n.parentId) ?? []), n])
  const rows: (Detail['categories'][number] & { level: number })[] = []
  const walk = (id: string | null, level: number) => {
    for (const n of groups.get(id) ?? []) {
      rows.push({ ...n, level })
      walk(n.id, level + 1)
    }
  }
  walk(null, 0)
  return rows
}
