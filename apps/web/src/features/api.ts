import { useEffect, useState } from 'react'
import { type Data, type Result, useHospital } from './model'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}
export async function request<T>(
  path: string,
  session?: Data,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch('/api/v1' + path, {
    method,
    signal,
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(session
        ? { 'X-Context-Version': String(session.version), 'X-CSRF-Token': session.csrf }
        : {}),
    },
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => null)
  if (!res.ok || !payload) {
    if (
      session &&
      (res.status === 401 || res.status === 403 || payload?.message?.includes('科室已变更'))
    )
      window.dispatchEvent(new Event('hos:refresh'))
    throw new ApiError(payload?.message ?? '服务暂不可用，请检查后端连接', res.status)
  }
  return payload.data
}
export function useQuery<T>(path: string, revision = 0) {
  const { data } = useHospital()
  const [state, set] = useState<{
    path: string
    value?: T
    error?: string
    source: Data
    revision: number
  }>()
  useEffect(() => {
    if (!path) return
    const abort = new AbortController()
    request<T>(path, data, 'GET', undefined, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) set({ value, path, source: data, revision })
      })
      .catch((e) => {
        if (!abort.signal.aborted)
          set({
            error: e instanceof ApiError ? e.message : '加载失败，请稍后重试',
            path,
            source: data,
            revision,
          })
      })
    return () => abort.abort()
  }, [path, data, revision])
  return state?.path === path && state.source === data && state.revision === revision
    ? state
    : { value: undefined, error: undefined }
}
export function useList<T, Extra = unknown>(path: string, filters: Record<string, string>) {
  const { data } = useHospital()
  const key = path + '?' + new URLSearchParams(filters)
  const [position, set] = useState({ key, page: 1 })
  const page = position.key === key ? position.page : 1
  const query = useQuery<Result<T> & Extra>(
    key + '&pageSize=' + data.settings.每页条数 + '&page=' + page,
  )
  const total = query.value?.total ?? 0
  const size = Number(data.settings.每页条数)
  useEffect(() => {
    if (query.value && page > 1 && total <= (page - 1) * size)
      set({ key, page: Math.max(1, Math.ceil(total / size)) })
  }, [key, page, total, query.value, size])
  return {
    value: query.value,
    rows: query.value?.items ?? [],
    error: query.error,
    loading: !query.value && !query.error,
    remote: { page, total, turn: (next: number) => set({ key, page: next }) },
  }
}
