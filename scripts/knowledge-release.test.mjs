import test from 'node:test'
import assert from 'node:assert/strict'
import { parseEnv } from 'node:util'
import {
  candidateSettings,
  composeFailure,
  localVectorImage,
  mergeSettings,
  checkKnowledgeConfig,
  checkKnowledgeRoutes,
  checkKnowledgeUpgrade,
} from './knowledge-release.mjs'
import { checkReplica } from './window-release.mjs'
import { readFileSync } from 'node:fs'
import { waitForDocker } from './docker-ready.mjs'

test('8.10 · 清理后保留失败项目、服务名与 SQL 行号，不泄露凭据', () => {
  const error = composeFailure('hos-drill-test', ['run', '--rm', '-T', 'knowledge-init'], {
    status: 3,
    stderr: 'psql:/worker.sql:25: ERROR: relation "public.pg_statistic" does not exist\nsecret-value',
  })
  assert.match(error.message, /hos-drill-test.*knowledge-init.*退出码 3.*第 25 行/)
  assert.doesNotMatch(error.message, /secret-value/)
  const task = composeFailure('hos-release', ['run', '-e', 'KEY=secret-value', 'api'], { status: 1 })
  assert.match(task.message, /run api/)
  assert.doesNotMatch(task.message, /secret-value/)
})

test('8.10 · 等待 Linux 引擎启动，权限不足或超时则停止部署', async () => {
  const missing = { status: 1, stderr: 'The system cannot find the file specified.' }
  const replies = [missing, { status: 1, stderr: 'Service Unavailable' }, { status: 0, stdout: '29.8.2\n' }]
  let elapsed = 0
  const options = {
    now: () => elapsed,
    sleep: async (ms) => { elapsed += ms },
    log: () => {},
    check: () => replies.shift() ?? missing,
  }
  assert.equal(await waitForDocker(options), '29.8.2')
  assert.equal(elapsed, 6000)
  await assert.rejects(
    waitForDocker({ ...options, check: () => ({ status: 1, stderr: 'permission denied' }) }),
    /无权访问/,
  )
  assert.equal(elapsed, 6000)
  await assert.rejects(waitForDocker({ ...options, timeout: 4500 }), /超时/)
  assert.equal(elapsed, 10500)
})

test('8.10 · 首次启用仅调整候选配置，保留已有密钥与试点范围', () => {
  const original = 'KNOWLEDGE_ENABLED=0\r\nKNOWLEDGE_PILOT_DEPARTMENTS=\r\nTOKEN="abc=12"\r\n'
  const current = parseEnv(original)
  const changes = candidateSettings(current)
  assert.equal(current.KNOWLEDGE_ENABLED, '0')
  const output = mergeSettings(original, changes)
  assert.equal(mergeSettings(output, changes), output)
  const next = parseEnv(output)
  assert.equal(next.TOKEN, 'abc=12')
  assert.equal(next.HOS_POSTGRES_IMAGE, localVectorImage)
  assert.equal(next.KNOWLEDGE_ENABLED, '1')
  assert.equal(next.KNOWLEDGE_PATIENT_ENABLED, '0')
  assert.equal(next.KNOWLEDGE_PILOT_DEPARTMENTS, 'heart')
  assert.deepEqual(candidateSettings({
    HOS_POSTGRES_IMAGE: 'internal-pg:17',
    KNOWLEDGE_ENABLED: '1',
    KNOWLEDGE_PATIENT_ENABLED: '1',
  }), {})
  assert.equal(candidateSettings({ KNOWLEDGE_PILOT_DEPARTMENTS: 'lung' }).KNOWLEDGE_PILOT_DEPARTMENTS, undefined)
})

test('8.10 · 生产灰度、凭据、容器网络和后台任务版本检查', () => {
  const conf = {
    KNOWLEDGE_ENABLED: '1',
    KNOWLEDGE_SECRET_KEY: '1'.repeat(64),
    HOS_KNOWLEDGE_WORKER_PASSWORD: '2'.repeat(64),
    KNOWLEDGE_PILOT_DEPARTMENTS: 'heart,lung',
  }
  const worker = {
    image: 'api:r1',
    healthcheck: {},
    networks: { data: {} },
    environment: {
      KNOWLEDGE_ENABLED: '1',
      KNOWLEDGE_SECRET_KEY: conf.KNOWLEDGE_SECRET_KEY,
      DATABASE_URL:
        'postgresql://hos_knowledge_worker:' +
        conf.HOS_KNOWLEDGE_WORKER_PASSWORD +
        '@postgres:5432/hos',
    },
  }
  const services = {
    api: { image: worker.image, environment: { KNOWLEDGE_ENABLED: '1' } },
    'knowledge-worker': worker,
  }
  checkKnowledgeConfig(conf, services, true)
  for (const change of [
    { KNOWLEDGE_ENABLED: '0' },
    { KNOWLEDGE_QA_ENABLED: 'true' },
    { KNOWLEDGE_PATIENT_ENABLED: '1' },
    { KNOWLEDGE_SECRET_KEY: '' },
    { HOS_DB_PASSWORD: conf.HOS_KNOWLEDGE_WORKER_PASSWORD },
    { KNOWLEDGE_EXTERNAL_AI_ENABLED: '1' },
    { KNOWLEDGE_PILOT_DEPARTMENTS: 'heart,,lung' },
  ]) {
    assert.throws(() => checkKnowledgeConfig({ ...conf, ...change }, services, true))
  }
  for (const change of [
    { image: 'api:r2' },
    { networks: { edge: {} } },
    { ports: [3000] },
    { healthcheck: null },
  ]) {
    assert.throws(() =>
      checkKnowledgeConfig(
        conf,
        { ...services, 'knowledge-worker': { ...worker, ...change } },
        true,
      ),
    )
  }
})

test('8.10 · 知识文档、授权、任务和引用缺失时拒绝切换', () => {
  const business = Object.fromEntries(
    [
      'knowledge_document_versions',
      'knowledge_permissions',
      'knowledge_tasks',
      'knowledge_citations',
      'knowledge_chunks',
      'knowledge_usage_events',
    ].map((k) => [k, { total: '1', checksum: 'a' }]),
  )
  const report = { knowledge: { versions: 1, digest: 'abc' }, business }
  checkKnowledgeUpgrade({}, report)
  checkKnowledgeUpgrade(report, report)
  assert.throws(() =>
    checkKnowledgeUpgrade(report, { ...report, knowledge: { versions: 1, digest: 'def' } }),
  )
  for (const name of Object.keys(business)) {
    const bad = JSON.parse(JSON.stringify(report))
    bad.business[name].checksum = 'b'
    assert.throws(() => checkReplica(report, bad))
    delete bad.business[name]
    assert.throws(() => checkKnowledgeUpgrade(report, bad))
  }
  const schema = readFileSync('packages/database/prisma/schema.prisma', 'utf8')
  const script = readFileSync('infra/deploy/business-state.mjs', 'utf8')
  for (const [, table] of schema.matchAll(/@@map\("(knowledge_\w+)"\)/g))
    assert.ok(script.includes("'" + table + "'"), table)
})

test('8.10 · 入口不可用、匿名读取或路由缺失均不能通过验收', async () => {
  const paths = []
  const get = async (path) => {
    paths.push(path)
    return path.startsWith('/api/')
      ? { status: 401 }
      : { status: 200, headers: { 'content-type': 'text/html' } }
  }
  await checkKnowledgeRoutes(get)
  assert.equal(paths.length, 6)
  for (const path of paths.slice())
    await assert.rejects(() =>
      checkKnowledgeRoutes((p) =>
        p === path ? { status: p.startsWith('/api/') ? 200 : 404 } : get(p),
      ),
    )
})
