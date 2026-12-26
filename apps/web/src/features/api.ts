import { useEffect, useRef, useState } from 'react'
import { type Data, type Result, useHospital } from './model'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}
class ConnectionError extends ApiError {
  constructor(status = 0) {
    super('无法连接后端服务，请确认项目已启动后重试。', status)
  }
}

export async function request<T>(
  path: string,
  session?: Pick<Data, 'version' | 'csrf'>,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
  key?: string,
): Promise<T> {
  const res = await fetch('/api/v1' + path, {
    method,
    signal,
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
      ...(session
        ? { 'X-Context-Version': String(session.version), 'X-CSRF-Token': session.csrf }
        : {}),
    },
    body: JSON.stringify(body),
  }).catch((error) => {
    if (signal?.aborted && signal.reason?.name !== 'TimeoutError') throw error
    throw new ConnectionError()
  })
  const payload = await res.json().catch(() => null)
  if (!payload || (res.ok && !Object.hasOwn(payload, 'data'))) throw new ConnectionError(res.status)
  if (!res.ok) {
    if (
      session &&
      (res.status === 401 || res.status === 403 || payload?.message?.includes('科室已变更'))
    )
      window.dispatchEvent(new Event('hos:refresh'))
    throw new ApiError(payload.message ?? '服务请求失败，请稍后重试。', res.status)
  }
  return payload.data
}
// 代理断连时 Next.js 可能只返回纯文本 500。只恢复工作区读取，不重发登录或业务写入。
export async function loadWorkspace(signal: AbortSignal) {
  const delays = [600, 4000]
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await request<Data>(
        '/me',
        undefined,
        'GET',
        undefined,
        AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      )
    } catch (e) {
      const delay = delays[attempt]
      if (
        signal.aborted ||
        !(e instanceof ConnectionError) ||
        (e.status >= 400 && e.status < 500) ||
        delay === undefined
      )
        throw e
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

export function useQuery<T>(path: string, revision = 0, refreshMs = 0) {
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
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      void request<T>(path, data, 'GET', undefined, abort.signal)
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
        .finally(() => {
          if (refreshMs && !abort.signal.aborted) timer = setTimeout(load, refreshMs)
        })
    }
    load()
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [path, data, revision, refreshMs])
  return state?.path === path && state.source === data && state.revision === revision
    ? state
    : { value: undefined, error: undefined }
}
export function useList<T, Extra = unknown>(
  path: string,
  filters: Record<string, string>,
  revision = 0,
) {
  const { data } = useHospital()
  const key = path + '?' + new URLSearchParams(filters)
  const [position, set] = useState({ key, page: 1 })
  const page = position.key === key ? position.page : 1
  const query = useQuery<Result<T> & Extra>(
    key + '&pageSize=' + data.settings.每页条数 + '&page=' + page,
    revision,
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

// 同一次确认在断线后复用提交标识，切换账号或窗口不会复用。仅在内存中保存。
export function useSubmission() {
  const pending = useRef(new Map<string, string>())
  return async function submit<T>(
    path: string,
    session: Pick<Data, 'version' | 'csrf'>,
    body: object,
  ) {
    const action = path.split('/').pop()
    if (
      !action ||
      !['book', 'pay', 'cancel', 'checkin', 'refund', 'review', 'create', 'close'].includes(action)
    )
      return request<T>(path, session, 'POST', body)
    const ref = JSON.stringify([session.csrf, session.version, path, body])
    const key = pending.current.get(ref) ?? crypto.randomUUID()
    pending.current.set(ref, key)
    try {
      const result = await request<T>(path, session, 'POST', body, AbortSignal.timeout(20000), key)
      pending.current.delete(ref)
      return result
    } catch (e) {
      if (e instanceof ConnectionError || (e instanceof ApiError && e.status >= 500)) {
        if (action === 'pay') {
          try {
            const original = await request<T>(
              path.slice(0, -3) + 'paymentResult',
              session,
              'POST',
              body,
              AbortSignal.timeout(8000),
              key,
            )
            pending.current.delete(ref)
            return original
          } catch {
            throw new Error('付款结果待核对，请刷新缴费记录核对原订单，勿重复收款。')
          }
        }
        throw new Error('提交结果待核对，请先刷新记录或保持原内容重试。')
      }
      pending.current.delete(ref)
      throw e
    }
  }
}
