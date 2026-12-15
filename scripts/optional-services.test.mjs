import test from 'node:test'
import assert from 'node:assert/strict'
import { startOptionalServices } from './optional-services.mjs'

function scenario(fail, overrides = {}) {
  const calls = []
  const warnings = []
  const run = (bin, args, options) => {
    assert.equal(bin, 'docker')
    const call = { step: args[1], service: args.at(-1), env: { ...options.env } }
    calls.push(call)
    return { status: fail(call) ? 1 : 0 }
  }
  return {
    calls,
    warnings,
    start: (strict = true) =>
      startOptionalServices(run, strict, overrides, (s) => warnings.push(s)),
  }
}

test('三个镜像首次拉取失败后，使用备用仓库启动对应服务', () => {
  const keys = {
    redis: 'HOS_REDIS_IMAGE',
    minio: 'HOS_MINIO_REPOSITORY',
    'bucket-init': 'HOS_MC_REPOSITORY',
  }
  const s = scenario(
    ({ step, service, env }) => step === 'inspect' || (step === 'pull' && !env[keys[service]]),
  )
  s.start()
  const started = s.calls.filter((c) => c.step === 'up' || c.step === 'run')
  assert.deepEqual(
    started.map((c) => c.service),
    ['redis', 'minio', 'bucket-init'],
  )
  for (const c of started) assert.ok(c.env[keys[c.service]])
  assert.equal(s.warnings.length, 3)
})

test('已有 Redis 镜像时直接复用，健康检查失败时不更换镜像', () => {
  const s = scenario(({ step, service }) => step === 'up' && service === 'redis')
  assert.throws(() => s.start(), /redis/)
  assert.equal(s.calls.filter((c) => c.step === 'pull' && c.service === 'redis').length, 1)
  assert.equal(s.calls.find((c) => c.step === 'up').env.HOS_REDIS_IMAGE, 'redis:7-alpine')
  assert.match(s.warnings[0], /健康检查/)
})

test('开发模式保留数据库与前后端，MinIO 失败时不运行存储桶初始化', () => {
  const s = scenario((c) => c.service === 'minio')
  s.start(false)
  assert.equal(
    s.calls.some((c) => c.service === 'bucket-init'),
    false,
  )
  assert.match(s.warnings.at(-1), /继续启动/)
})

test('尊重指定的镜像仓库，区分客户端初始化与服务端失败', () => {
  const s = scenario((c) => c.service === 'bucket-init', {
    HOS_MC_REPOSITORY: 'registry.example/mc',
  })
  assert.throws(() => s.start(), /bucket-init/)
  assert.equal(s.calls.filter((c) => c.service === 'bucket-init').length, 1)
  assert.match(s.warnings[0], /镜像拉取失败/)
})
