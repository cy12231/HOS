// 在本机以生产模式做短时联调。只使用本次新建的数据库，不接管正在运行的开发服务。
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveLocal } from './https-server.mjs'
import { PrismaClient } from '@prisma/client'
import { checkUrl, smoke } from './release-health.mjs'

assert.notEqual(process.env.NODE_ENV, 'production')
const app = new URL(process.env.DATABASE_URL),
  owner = new URL(process.env.MIGRATION_DATABASE_URL)
for (const endpoint of [
  app,
  owner,
  new URL(process.env.REDIS_URL),
  new URL(process.env.MINIO_ENDPOINT),
]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname), '演练仅允许本机服务')
}
assert.equal(app.host, owner.host)
assert.equal(app.username, 'hos_app')
assert.equal(owner.username, 'hos_owner')
const cert = readFileSync('infra/deploy/private/tls/fullchain.pem')
const key = readFileSync('infra/deploy/private/tls/privkey.pem')
const name = 'hos_release_test_' + randomBytes(10).toString('hex')
const recovery = process.argv.includes('--recovery')
const restoredName = name + '_copy'
const admin = new PrismaClient({ datasourceUrl: new URL('/postgres', owner).href })
const password = randomBytes(9).toString('hex')
const run = (...args) =>
  execFileSync(process.execPath, args, { stdio: 'inherit', windowsHide: true })
let restored = false,
  created = false,
  service
try {
  await admin.$executeRawUnsafe('CREATE DATABASE "' + name + '" TEMPLATE template0')
  created = true
  Object.assign(process.env, {
    DATABASE_URL: new URL('/' + name, app).href,
    MIGRATION_DATABASE_URL: new URL('/' + name, owner).href,
    HOS_PORTAL_KEY: randomBytes(32).toString('hex'),
    HOS_INITIAL_PASSWORD: password,
    NODE_ENV: 'production',
    HOS_LOCAL_DEMO: '0',
    HOS_GATEWAY_ONLY: '1',
    NEXT_TELEMETRY_DISABLED: '1',
    HOS_RESEND_API_KEY: '',
    HOS_QQ_SMTP_CODE: '',
    HOS_EMAIL_FROM: '',
  })
  run(
    'packages/database/prisma-cli.mjs',
    'migrate',
    'deploy',
    '--schema',
    'packages/database/prisma/schema.prisma',
  )
  delete process.env.MIGRATION_DATABASE_URL
  run('infra/deploy/bootstrap.mjs')
  delete process.env.HOS_INITIAL_PASSWORD
  run('infra/deploy/bootstrap.mjs')
  run('packages/database/verify.mjs')
  run('infra/deploy/reconcile.mjs')
  service = await serveLocal({ cert, key })
  const { origin } = service
  await smoke(origin, cert)
  const result = await checkUrl(
    origin,
    cert,
    '/api/v1/auth/login',
    { origin, 'content-type': 'application/json' },
    JSON.stringify({ login: '10001', password }),
  )
  assert.ok([200, 201].includes(result.status), '管理员登录失败 ' + result.status)
  const cookie = result.headers['set-cookie']?.[0] || ''
  assert.ok(/; Secure/i.test(cookie) && /; HttpOnly/i.test(cookie), '会话保护属性缺失')
  assert.equal(
    (await checkUrl(origin, cert, '/api/v1/me', { cookie: cookie.split(';')[0] })).status,
    200,
  )
  console.log('生产模式管理员登录、安全会话及个人工作台验证通过。')
  if (recovery) {
    const previous = JSON.parse(
      readFileSync('infra/deploy/private/local-release.json', 'utf8'),
    ).current
    assert.match(previous, /^[a-f0-9]{20}$/)
    const oldRoot = join('infra/deploy/private/versions', previous)
    const buildId = 'apps/web/.next/BUILD_ID'
    assert.notEqual(
      readFileSync(join(oldRoot, buildId), 'utf8'),
      readFileSync(buildId, 'utf8'),
      '回退目标与当前构建相同',
    )
    const redis = process.env.REDIS_URL
    process.env.REDIS_URL = 'redis://127.0.0.1:1'
    try {
      const down = await checkUrl(origin, cert, '/api/v1/health/ready')
      assert.equal(JSON.parse(down.data).data.degraded, true)
    } finally {
      process.env.REDIS_URL = redis
    }
    assert.equal(
      JSON.parse((await checkUrl(origin, cert, '/api/v1/health/ready')).data).data.degraded,
      false,
    )
    console.log('缓存断连降级和恢复通过。')
    await service.close()
    service = undefined
    const { storage, download } = await import('../apps/api/dist/modules/operations/attachments.js')
    const { client } = storage()
    const bucket = 'hos-recovery-' + randomBytes(10).toString('hex')
    const objectKey = 'sample.pdf'
    const fixture = Buffer.from('%PDF-1.4\n% synthetic sample\n%%EOF')
    const { createHash } = await import('node:crypto')
    const file = {
      objectKey,
      bytes: fixture.length,
      sha256: createHash('sha256').update(fixture).digest('hex'),
    }
    await client.makeBucket(bucket)
    try {
      process.env.MINIO_BUCKET = bucket
      await client.putObject(bucket, objectKey, fixture)
      const saved = await download(file)
      const source = new PrismaClient()
      let marker
      try {
        const hospital = await source.hospital.findFirstOrThrow()
        marker = await source.patient.create({
          data: {
            hospitalId: hospital.id,
            number: 'P90001',
            name: '恢复测试患者',
            sex: '未知',
            age: 32,
          },
        })
      } finally {
        await source.$disconnect()
      }
      const report = () =>
        JSON.parse(
          execFileSync(process.execPath, ['infra/deploy/reconcile.mjs'], {
            encoding: 'utf8',
            windowsHide: true,
          }),
        )
      const baseline = report()
      assert.equal(baseline.business.patients.total, '1')
      await admin.$executeRawUnsafe(
        'CREATE DATABASE "' + restoredName + '" TEMPLATE "' + name + '"',
      )
      restored = true
      await client.removeObject(bucket, objectKey)
      await assert.rejects(download(file))
      await client.putObject(bucket, objectKey, Buffer.from(saved.content, 'base64'))
      assert.deepEqual(await download(file), saved)
      process.env.DATABASE_URL = new URL('/' + restoredName, app).href
      assert.deepEqual(report(), baseline)
      console.log('临时库快照、模拟附件恢复及业务数据核对通过。')
      for (const root of [oldRoot, process.cwd()]) {
        service = await serveLocal({ cert, key, root })
        await smoke(service.origin, cert)
        const me = await checkUrl(service.origin, cert, '/api/v1/me', {
          cookie: cookie.split(';')[0],
        })
        assert.equal(me.status, 200)
        await service.close()
        service = undefined
        const copy = new PrismaClient()
        try {
          assert.deepEqual(
            await copy.patient.findUniqueOrThrow({ where: { id: marker.id } }),
            marker,
          )
          assert.deepEqual(report().business, baseline.business)
        } finally {
          await copy.$disconnect()
        }
      }
      console.log('本机旧版本回退、切回当前构建及重启后患者数据和会话核对通过。')
    } finally {
      await client.removeObject(bucket, objectKey)
      await client.removeBucket(bucket)
    }
  }
} finally {
  await service?.close()
  try {
    if (restored) await admin.$executeRawUnsafe('DROP DATABASE "' + restoredName + '"')
    if (created && /^hos_release_test_[a-f0-9]{20}$/.test(name)) {
      await admin.$executeRawUnsafe('DROP DATABASE "' + name + '"')
      console.log('已移除本次演练临时库。')
    }
  } finally {
    await admin.$disconnect()
  }
}
