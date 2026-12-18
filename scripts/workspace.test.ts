import test from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, loadWorkspace, request } from '../apps/web/src/features/api'

test('工作区连接重置后只重试读取，保留已登录会话', async (t) => {
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/v1/me')
    assert.equal(init.method, 'GET')
    assert.equal(init.body, undefined)
    attempts++
    if (attempts === 1) return new Response('Internal Server Error', { status: 500 })
    if (attempts === 2) throw new TypeError('连接重置')
    return Response.json({ data: { user: { role: '超级管理员' } } })
  })
  const result = await loadWorkspace(new AbortController().signal)
  assert.equal(result.user.role, '超级管理员')
  assert.equal(attempts, 3)
})
test('无法连接时限制重试次数，登录请求只发一次', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('Bad Gateway', { status: 502 }),
  )
  await assert.rejects(loadWorkspace(new AbortController().signal), /无法连接后端/)
  assert.equal(fetch.mock.callCount(), 3)
  await assert.rejects(request('/auth/login', undefined, 'POST', {}), /无法连接后端/)
  assert.equal(fetch.mock.callCount(), 4)
})
test('未登录和后端明确返回的数据库错误保留原有提示，不重试', async (t) => {
  let status = 401
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ message: '后端提示' }, { status }),
  )
  for (status of [401, 403, 503]) {
    await assert.rejects(
      loadWorkspace(new AbortController().signal),
      (e: unknown) => e instanceof ApiError && e.status === status && e.message === '后端提示',
    )
  }
  assert.equal(fetch.mock.callCount(), 3)
})
test('会话切换中止旧工作区请求', async (t) => {
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    controller.abort()
    throw new DOMException('已取消', 'AbortError')
  })
  await assert.rejects(loadWorkspace(controller.signal), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})
