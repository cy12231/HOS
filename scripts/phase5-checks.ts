import type { PrismaClient } from '@prisma/client'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function verifySharedState(url: string) {
  const { createApp } = await import('../apps/api/src/main')
  const { SharedState } = await import('../apps/api/src/modules/operations/shared-state')
  const app = await createApp()
  const first = new SharedState(),
    second = new SharedState(),
    down = new SharedState()
  const saved = process.env.REDIS_URL
  const key = randomUUID()
  try {
    await app.listen(0, '127.0.0.1')
    const other = (await app.getUrl()) + '/api/v1'
    const phone = '13900000079'
    async function send(base: string, mode: string, body: object) {
      const res = await fetch(base + '/patient/auth/' + mode, {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ phone, ...body }),
      })
      await res.arrayBuffer()
      return res.status
    }
    let code = ''
    const log = console.info
    try {
      console.info = (line: string) => {
        code = line.match(/验证码 (\d{6})/)?.[1] ?? ''
      }
      assert.equal(await send(url, 'code', { purpose: 'register' }), 201)
    } finally {
      console.info = log
    }
    assert.match(code, /^\d{6}$/)
    const data = { password: 'abc123', confirm: 'abc123', code }
    assert.equal(await send(other, 'reset', data), 400)
    assert.equal(await send(other, 'register', data), 201)
    assert.equal(await send(url, 'register', data), 400)
    await first.issue(key, '111111')
    const attempts = await Promise.allSettled([
      first.verify(key, '111111'),
      second.verify(key, '111111'),
    ])
    assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1)
    await first.issue(key, '222222')
    for (let i = 0; i < 5; i++) await assert.rejects(second.verify(key, '111111'), { status: 400 })
    await assert.rejects(first.verify(key, '222222'), { status: 400 })
    await first.limit(key, 1)
    await assert.rejects(second.limit(key, 1), { status: 429 })
    await second.clear(key)
    await first.limit(key, 1)
    await first.clear(key)
    await first.issue(key, '333333')
    process.env.REDIS_URL = 'redis://127.0.0.1:1'
    await assert.rejects(down.verify(key, '333333'), { status: 503 })
    assert.equal(await down.dictionary(key, async () => 7), 7)
    process.env.REDIS_URL = saved
    await second.verify(key, '333333')
    console.log('双实例注册、验证码并发消费、错误上限、共享限速与断线降级通过')
  } finally {
    process.env.REDIS_URL = saved
    for (const state of [first, second, down]) state.onModuleDestroy()
    await app.close()
  }
}

export async function auditPlan(db: PrismaClient, requestId: string) {
  // 仅读取计划与耗时，不输出参数或数据行。
  const plan = await db.$queryRaw<
    Array<{ 'QUERY PLAN': string }>
  >`EXPLAIN (ANALYZE,BUFFERS) SELECT id FROM audit_logs WHERE "requestId"=${requestId}`
  for (const row of plan) {
    const line = row['QUERY PLAN']
    if (/Scan|Execution Time|Buffers/.test(line)) console.log('审计查询计划', line.trim())
  }
}
