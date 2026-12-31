import type { TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { RequestHandler } from 'express'

// 同进程顺序联调时只初始化一次空表。快照取自建表后、写入任何测试数据之前。
let emptyDatabase: Buffer | undefined
export async function testHospital(t: TestContext, testPage?: RequestHandler) {
  // 本机配置了真实邮件通道时，隔离测试仍只使用模拟服务。
  process.env.HOS_QQ_SMTP_CODE = ''
  process.env.HOS_RESEND_API_KEY = ''
  process.env.HOS_EMAIL_FROM = ''
  process.env.NODE_ENV = 'test'
  process.env.HOS_LOCAL_DEMO = '1'
  process.env.HOS_WEB_ORIGIN = 'http://localhost:3000'
  const name = 'test-' + process.pid + '.db'
  const dir = resolve('node_modules/.hos-demo')
  const dbPath = resolve(dir, name)
  assert.ok(!existsSync(dbPath), '隔离测试库已存在，禁止复用旧数据')
  if (emptyDatabase) {
    writeFileSync(dbPath, emptyDatabase, { flag: 'wx' })
  } else {
    execFileSync(
      process.execPath,
      [
        resolve('packages/database/prisma-cli.mjs'),
        'db',
        'push',
        '--skip-generate',
        '--schema',
        'schema.prisma',
      ],
      {
        cwd: dir,
        env: {
          ...process.env,
          CHECKPOINT_DISABLE: '1',
          DO_NOT_TRACK: '1',
          PRISMA_HIDE_UPDATE_MESSAGE: '1',
          DATABASE_URL: 'file:./' + name,
        },
      },
    )
    const { installWindowConstraints } = await import('./window-constraints.mjs')
    installWindowConstraints(dbPath)
    const { installKnowledgeConstraints } = await import('./knowledge-constraints.mjs')
    installKnowledgeConstraints(dbPath)
    emptyDatabase = readFileSync(dbPath)
  }
  return startHospital(t, true, testPage)
}
export async function startHospital(t: TestContext, sqlite: boolean, testPage?: RequestHandler) {
  assert.equal(process.env.NODE_ENV, 'test')
  if (!sqlite) {
    assert.equal(process.env.HOS_LOCAL_DEMO, '0')
    assert.match(new URL(process.env.DATABASE_URL!).pathname, /^\/hos_test_[a-f0-9]{20}$/)
  }
  const { createApp } = await import('../apps/api/src/main')
  const { Database, localDay, hashPassword } =
    await import('../apps/api/src/modules/operations/database')
  const { seed } = await import('../apps/api/src/modules/operations/fixtures')
  const app = await createApp()
  if (sqlite && testPage) app.use(testPage)
  const db = app.get(Database).client
  t.after(async () => {
    await app.close()
    if (sqlite) unlinkSync(resolve('node_modules/.hos-demo', 'test-' + process.pid + '.db'))
  })
  if (!sqlite) {
    const [identity] = await db.$queryRawUnsafe<{ dbname: string; actor: string }[]>(
      'SELECT current_database() AS dbname,current_user AS actor',
    )
    assert.equal(identity?.dbname, new URL(process.env.DATABASE_URL!).pathname.slice(1))
    assert.equal(identity?.actor, 'hos_app')
  }
  await seed(db, '123456', sqlite)
  await app.listen(0, '127.0.0.1')
  const url = (await app.getUrl()) + '/api/v1'
  async function session(login: string, password = '123456') {
    let cookie = '',
      csrf = '',
      version = 1
    async function call(
      path: string,
      method = 'GET',
      body?: unknown,
      status: number | number[] = method === 'POST' ? 201 : 200,
      key: string = randomUUID(),
    ) {
      const res = await fetch(url + path, {
        method,
        headers: {
          cookie,
          ...(key && method !== 'GET' ? { 'idempotency-key': key } : {}),
          origin: 'http://localhost:3000',
          ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }),
          'x-context-version': String(version),
          'x-csrf-token': csrf,
        },
        body: body instanceof FormData ? body : JSON.stringify(body),
      })
      const payload = res.headers.get('content-type')?.includes('application/octet-stream')
        ? { data: Buffer.from(await res.arrayBuffer()) }
        : await res.json()
      const message = method + ' ' + path + ' ' + JSON.stringify(payload).slice(0, 200)
      if (Array.isArray(status)) assert.ok(status.includes(res.status), message)
      else assert.equal(res.status, status, message)
      if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0]!
      if (path === '/me' && payload.data) {
        csrf = payload.data.csrf
        version = payload.data.version
      }
      return Array.isArray(status) ? res.status : payload.data
    }
    await call('/auth/login', 'POST', { login, password })
    await call('/me')
    return call
  }
  return { url, session, db, localDay, hashPassword }
}
