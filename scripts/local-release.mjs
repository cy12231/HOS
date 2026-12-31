import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { PrismaClient } from '@prisma/client'
import { serveLocal } from './https-server.mjs'
import { smoke } from './release-health.mjs'

const dir = resolve('infra/deploy/private')
const credentials = join(dir, 'local.env')
const state = join(dir, 'local-release.json')
const marker = join(dir, 'local-running')
const read = (path) => readFileSync(path, 'utf8')
const random = (n) => randomBytes(n).toString('hex')
const run = (args, env = {}) =>
  execFileSync(process.execPath, args, {
    env: { ...process.env, ...env },
    stdio: 'inherit',
    windowsHide: true,
  })

function snapshot(root) {
  assert.ok(
    existsSync('apps/web/.next/BUILD_ID') && existsSync('apps/api/dist/main.js'),
    '请先完成前后端生产构建',
  )
  mkdirSync(root, { recursive: true })
  for (const path of [
    'apps/web/.next',
    'apps/web/public',
    'apps/web/package.json',
    'apps/web/next.config.mjs',
    'apps/api/dist',
    'packages/contracts',
    'packages/database/verify.mjs',
    'infra/deploy/reconcile.mjs',
    'infra/deploy/business-state.mjs',
  ]) {
    cpSync(path, join(root, path), {
      recursive: true,
      filter: (p) => !['dev', 'cache', 'diagnostics'].includes(basename(p)) || !p.includes('.next'),
    })
  }
}

async function prepare(rollback) {
  const source = parseEnv(read('.env'))
  const release = parseEnv(read(join(dir, 'release.env')))
  const app = new URL(source.DATABASE_URL),
    owner = new URL(source.MIGRATION_DATABASE_URL)
  for (const u of [app, owner, new URL(source.REDIS_URL), new URL(source.MINIO_ENDPOINT)]) {
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname), '仅允许使用本机依赖')
  }
  assert.equal(app.host, owner.host)
  assert.equal(app.username, 'hos_app')
  assert.equal(owner.username, 'hos_owner')
  if (!existsSync(credentials)) {
    assert.ok(!rollback && !existsSync(state), '缺少原本机预发布密钥，禁止自动重建')
    writeFileSync(
      credentials,
      [
        'LOCAL_ID=' + random(8),
        'HOS_PORTAL_KEY=' + random(32),
        'HOS_INITIAL_PASSWORD=' + random(9),
        '',
      ].join('\n'),
      { flag: 'wx', mode: 0o600 },
    )
  }
  const local = parseEnv(read(credentials))
  assert.match(local.LOCAL_ID, /^[a-f0-9]{16}$/)
  assert.match(local.HOS_PORTAL_KEY, /^[a-f0-9]{64}$/)
  const name = 'hos_local_' + local.LOCAL_ID
  const bucket = 'hos-local-' + local.LOCAL_ID
  assert.ok(
    app.pathname !== '/' + name && owner.pathname !== '/' + name && source.MINIO_BUCKET !== bucket,
    '预发布数据必须独立',
  )
  const active = existsSync(state) ? JSON.parse(read(state)) : {}
  if (active.id) assert.equal(active.id, local.LOCAL_ID, '密钥文件与本机版本不一致')
  const current = rollback ? active.previous : random(10)
  assert.ok(/^[a-f0-9]{20}$/.test(current), '没有可用的上一版本')
  const root = join(dir, 'versions', current)
  if (!rollback) snapshot(root)
  const admin = new PrismaClient({ datasourceUrl: new URL('/postgres', owner).href })
  try {
    const found = await admin.$queryRaw`SELECT datname FROM pg_database WHERE datname = ${name}`
    if (!found.length) {
      assert.ok(!active.current, '已发布数据库不存在，请先恢复数据')
      await admin.$executeRawUnsafe('CREATE DATABASE "' + name + '" TEMPLATE template0')
    }
  } finally {
    await admin.$disconnect()
  }
  Object.assign(process.env, {
    NODE_ENV: 'production',
    HOS_GATEWAY_ONLY: '1',
    HOS_LOCAL_DEMO: '0',
    NEXT_TELEMETRY_DISABLED: '1',
    DATABASE_URL: new URL('/' + name, app).href,
    REDIS_URL: source.REDIS_URL,
    MINIO_ENDPOINT: source.MINIO_ENDPOINT,
    MINIO_ACCESS_KEY: source.MINIO_ROOT_USER,
    MINIO_SECRET_KEY: source.MINIO_ROOT_PASSWORD,
    MINIO_BUCKET: bucket,
    HOS_PORTAL_KEY: local.HOS_PORTAL_KEY,
    HOS_RESEND_API_KEY: release.HOS_RESEND_API_KEY || '',
    HOS_QQ_SMTP_CODE: release.HOS_QQ_SMTP_CODE || '',
    HOS_EMAIL_FROM: release.HOS_EMAIL_FROM || '',
  })
  const { storage } = await import(
    pathToFileURL(join(root, 'apps/api/dist/modules/operations/attachments.js')).href
  )
  const { client } = storage()
  if (!(await client.bucketExists(bucket))) {
    assert.ok(!active.current, '已发布存储桶不存在，请先恢复数据')
    await client.makeBucket(bucket)
  }
  if (!rollback) {
    run(
      [
        'packages/database/prisma-cli.mjs',
        'migrate',
        'deploy',
        '--schema',
        'packages/database/prisma/schema.prisma',
      ],
      { MIGRATION_DATABASE_URL: new URL('/' + name, owner).href },
    )
    run(['infra/deploy/bootstrap.mjs'], { HOS_INITIAL_PASSWORD: local.HOS_INITIAL_PASSWORD || '' })
  }
  run([join(root, 'packages/database/verify.mjs')])
  run([join(root, 'infra/deploy/reconcile.mjs')])
  return { root, record: { current, previous: active.current, id: local.LOCAL_ID } }
}

async function main() {
  const cmd = process.argv[2]
  if (cmd === 'stop') {
    if (!existsSync(marker)) return console.log('本机预发布未运行。')
    unlinkSync(marker)
    return console.log('已通知本机预发布服务停止。')
  }
  assert.ok(['start', 'rollback'].includes(cmd))
  run(['scripts/deploy.mjs', 'init'])
  const conf = parseEnv(read(join(dir, 'release.env')))
  const port = Number(conf.HOS_LOCAL_HTTPS_PORT || conf.HOS_HTTPS_PORT)
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
  const probe = createServer()
  probe.listen(port, '127.0.0.1')
  await once(probe, 'listening')
  await new Promise((resolve) => probe.close(resolve))
  const cert = readFileSync(join(dir, 'tls/fullchain.pem')),
    key = readFileSync(join(dir, 'tls/privkey.pem'))
  const { root, record } = await prepare(cmd === 'rollback')
  const service = await serveLocal({ cert, key, port, root })
  try {
    await smoke(service.origin, cert)
    writeFileSync(state, JSON.stringify(record), { mode: 0o600 })
    writeFileSync(marker, record.current, { mode: 0o600 })
    console.log('本机预发布已启动', service.origin, '版本', record.current)
    while (existsSync(marker)) await delay(500)
  } finally {
    await service.close()
  }
}
main().catch((e) => {
  if (e.code === 'EADDRINUSE') console.error('HTTPS 端口已被占用，请先检查正在运行的服务。')
  else
    console.error(
      '本机预发布启动失败',
      e.code || e.name,
      e instanceof assert.AssertionError ? e.message : '请检查本机依赖、生产构建和部署配置。',
    )
  process.exitCode = 1
})
