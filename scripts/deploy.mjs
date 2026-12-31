import {
  checkKnowledgeConfig,
  candidateSettings,
  composeFailure,
  mergeSettings,
  localVectorImage,
  checkKnowledgeRoutes,
  checkKnowledgeUpgrade,
} from './knowledge-release.mjs'
import { spawnSync } from 'node:child_process'
import { randomBytes, X509Certificate, createPrivateKey, createHash, createHmac } from 'node:crypto'
import {
  existsSync,
  appendFileSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  createReadStream,
  unlinkSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { once as onEvent } from 'node:events'
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { parseEnv } from 'node:util'
import { smoke, checkUrl } from './release-health.mjs'
import { waitForDocker } from './docker-ready.mjs'
import { checkBaseline, checkRestoredBaseline, checkUpgrade, publishWindows } from './window-release.mjs'

const dir = resolve('infra/deploy/private')
const file = join(dir, 'release.env'),
  tls = join(dir, 'tls'),
  backups = join(dir, 'backups')
const cert = join(tls, 'fullchain.pem'),
  key = join(tls, 'privkey.pem')
const state = join(dir, 'release.json')
const random = (n = 32) => randomBytes(n).toString('hex')
const [cmd, arg] = process.argv.slice(2)
const read = (p) => readFileSync(p, 'utf8')
const save = (p, v) => writeFileSync(p, v, { flag: 'wx', mode: 0o600 })
function init() {
  for (const path of [dir, tls, backups]) mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!existsSync(file))
    save(
      file,
      [
        'HOS_WEB_ORIGIN=https://localhost:9443',
        'HOS_HTTPS_PORT=9443',
        'HOS_LOCAL_HTTPS_PORT=8443',
        'MINIO_ROOT_USER=hosstorage',
        ...[
          'POSTGRES_PASSWORD',
          'HOS_DB_PASSWORD',
          'REDIS_PASSWORD',
          'MINIO_ROOT_PASSWORD',
          'STORAGE_PASSWORD',
          'HOS_PORTAL_KEY',
          'BACKUP_SIGNING_KEY',
          'KNOWLEDGE_SECRET_KEY',
          'HOS_KNOWLEDGE_WORKER_PASSWORD',
        ].map((k) => k + '=' + random()),
        'HOS_INITIAL_PASSWORD=' + random(9),
        'KNOWLEDGE_ENABLED=0',
        'KNOWLEDGE_PILOT_DEPARTMENTS=',
        'KNOWLEDGE_PATIENT_ENABLED=0',
        'KNOWLEDGE_QA_ENABLED=1',
        'KNOWLEDGE_VECTOR_ENABLED=0',
        'HOS_RESEND_API_KEY=',
        'HOS_QQ_SMTP_CODE=',
        'HOS_EMAIL_FROM=',
        '',
      ].join('\n'),
    )
  if (!existsSync(cert) && !existsSync(key)) {
    const res =
      process.platform === 'win32'
        ? spawnSync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-File', resolve('infra/deploy/localhost.ps1')],
            { windowsHide: true },
          )
        : spawnSync(
            'openssl',
            [
              'req',
              '-x509',
              '-newkey',
              'rsa:3072',
              '-sha256',
              '-nodes',
              '-days',
              '30',
              '-subj',
              '/CN=localhost',
              '-addext',
              'subjectAltName=DNS:localhost,IP:127.0.0.1',
              '-keyout',
              key,
              '-out',
              cert,
            ],
            { windowsHide: true },
          )
    if (res.status !== 0) throw new Error('本地证书生成失败，请检查系统证书工具或提供证书和私钥')
  }
  console.log('本机部署文件已就绪，已有密钥不会被替换。')
}
async function hash(path) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path)) h.update(chunk)
  return h.digest('hex')
}
async function run() {
  if (cmd === 'init') init()
  if (!existsSync(file)) throw new Error('请先运行 npm run deploy:init')
  const original = read(file)
  const conf = parseEnv(original)
  const staged = process.argv.includes('--candidate')
  const changes = staged ? candidateSettings(conf) : {}
  if (staged) {
    assert.ok(['check', 'knowledge-image', 'knowledge-upgrade', 'drill'].includes(cmd))
    Object.assign(conf, changes)
  }
  if (cmd === 'knowledge-init') {
    const defaults = {
      KNOWLEDGE_ENABLED: '0',
      KNOWLEDGE_PATIENT_ENABLED: '0',
      KNOWLEDGE_QA_ENABLED: '1',
      KNOWLEDGE_PILOT_DEPARTMENTS: '',
      KNOWLEDGE_VECTOR_ENABLED: '0',
      KNOWLEDGE_SECRET_KEY: random(),
      HOS_KNOWLEDGE_WORKER_PASSWORD: random(),
    }
    const missing = Object.entries(defaults).filter(([k]) => !Object.hasOwn(conf, k))
    if (missing.length)
      appendFileSync(file, '\n' + missing.map(([k, v]) => k + '=' + v).join('\n') + '\n')
    return console.log('知识库私有配置已补齐，已有配置保持不变。')
  }
  const drill = cmd === 'drill'
  const knowledgeUpgrade = cmd === 'knowledge-upgrade'
  const windowUpgrade = cmd === 'window-upgrade' || knowledgeUpgrade
  const knowledge = conf.KNOWLEDGE_ENABLED === '1' || (drill && arg === 'knowledge')
  const checkOnly = cmd === 'check' || (drill && arg === '--check')
  const sandbox = 'hos-drill-' + random(8)
  if (drill) {
    const probe = createServer()
    probe.listen(0, '127.0.0.1')
    await onEvent(probe, 'listening')
    conf.HOS_HTTPS_PORT = String(probe.address().port)
    await new Promise((done) => probe.close(done))
    conf.HOS_WEB_ORIGIN = 'https://localhost:' + conf.HOS_HTTPS_PORT
    for (const k of [
      'POSTGRES_PASSWORD',
      'HOS_DB_PASSWORD',
      'REDIS_PASSWORD',
      'MINIO_ROOT_PASSWORD',
      'STORAGE_PASSWORD',
      'HOS_PORTAL_KEY',
      'BACKUP_SIGNING_KEY',
      'HOS_KNOWLEDGE_WORKER_PASSWORD',
      'KNOWLEDGE_SECRET_KEY',
    ])
      conf[k] = random()
    if (knowledge) conf.KNOWLEDGE_ENABLED = '1'
    conf.HOS_INITIAL_PASSWORD = random(9)
    conf.HOS_EMAIL_FROM = conf.HOS_QQ_SMTP_CODE = conf.HOS_RESEND_API_KEY = ''
  }
  const origin = conf.HOS_WEB_ORIGIN
  if (!/^[a-f0-9]{64}$/.test(conf.BACKUP_SIGNING_KEY)) throw new Error('缺少独立备份签名密钥')
  const sign = (meta) =>
    createHmac('sha256', conf.BACKUP_SIGNING_KEY).update(JSON.stringify(meta)).digest('hex')
  if (!checkOnly && !['init', 'verify'].includes(cmd)) {
    const local = spawnSync(
      'docker',
      ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
      { encoding: 'utf8', windowsHide: true },
    )
    if (
      local.status !== 0 ||
      !/^(npipe|unix):/.test(process.env.DOCKER_HOST || local.stdout.trim())
    )
      throw new Error('请切换到本机 Docker 引擎')
    await waitForDocker()
  }
  const active = existsSync(state) ? JSON.parse(read(state)) : {}
  let version = active.current || 'check'
  let project = drill ? sandbox : 'hos-release'
  let disableKnowledge =
    (cmd === 'rollback' && arg !== 'current') || (cmd === 'backup' && active.knowledge !== true)
  function compose(args, capture = false, release = version) {
    const initWorker = args[0] === 'run' && args.includes('knowledge-init')
    const env = { ...process.env }
    for (const k of Object.keys(env))
      if (/^(HOS_|POSTGRES_|MINIO_|REDIS_|STORAGE_|COMPOSE_|KNOWLEDGE_)/i.test(k)) delete env[k]
    const result = spawnSync(
      'docker',
      [
        'compose',
        '-p',
        project,
        '--env-file',
        file,
        '-f',
        'compose.production.yaml',
        '--profile',
        'maintenance',
        '--profile',
        'knowledge',
        ...args,
      ],
      {
        windowsHide: true,
        encoding: 'utf8',
        env: {
          ...env,
          ...changes,
          ...(drill ? conf : {}),
          ...(project.startsWith('hos-restore-')
            ? { HOS_EMAIL_FROM: '', HOS_QQ_SMTP_CODE: '', HOS_RESEND_API_KEY: '' }
            : {}),
          ...(disableKnowledge ? { KNOWLEDGE_ENABLED: '0' } : {}),
          HOS_RELEASE: release,
        },
        stdio: initWorker ? ['ignore', 'inherit', 'pipe'] : capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
      },
    )
    if (result.status !== 0) throw composeFailure(project, args, result)
    return result.stdout?.trim()
  }
  const once = (service, ...args) => compose(['run', '--rm', '--no-deps', '-T', service, ...args])
  function drillObject(write) {
    assert.ok(drill)
    once(
      'api',
      'node',
      '-e',
      `
      const { storage } = require('./apps/api/dist/modules/operations/attachments.js')
      const { client, bucket } = storage()
      const key = 'drill/sample.txt'
      async function check() {
        if (${write}) await client.putObject(bucket, key, 'hos-drill')
        const stream = await client.getObject(bucket, key)
        let result = ''
        for await (const chunk of stream) result += chunk
        require('node:assert/strict').equal(result, 'hos-drill')
      }
      check().catch(() => { process.exitCode = 1 })`,
    )
  }
  function drillKnowledge(step) {
    assert.ok(drill && project === sandbox)
    verifyIsolation()
    compose([
      'run',
      '--rm',
      '--no-deps',
      '-T',
      '-e',
      'HOS_DRILL_PROJECT=' + project,
      'api',
      'node',
      'infra/deploy/knowledge-fixture.mjs',
      step,
    ])
  }
  const up = (...services) =>
    compose(['up', '-d', '--no-build', '--wait', '--wait-timeout', '180', ...services])
  const data = ['postgres', 'redis', 'minio']
  const evidence = {}
  const reports = (release = version, ...options) =>
    JSON.parse(
      compose(
        ['run', '--rm', '--no-deps', '-T', 'api', 'node', 'infra/deploy/reconcile.mjs', ...options],
        true,
        release,
      ),
    )
  const checkKnowledge = async (target) => {
    await checkKnowledgeRoutes((path) => checkUrl(target, read(cert), path))
    const healthy = compose(['ps', '--format', '{{.Health}}', 'knowledge-worker'], true)
    assert.equal(healthy, 'healthy', '知识库任务服务尚未就绪')
    console.log('知识库页面、匿名访问限制和后台任务心跳通过。')
  }
  const start = async (windows = false, withKnowledge = knowledge && !disableKnowledge) => {
    up('api', 'web', ...(withKnowledge ? ['knowledge-worker'] : []))
    compose(['up', '-d', '--no-deps', '--force-recreate', '--wait', 'gateway'])
    console.log('正在检查网关 HTTPS、前端资源与接口，项目', project, '版本', version)
    await smoke(origin, read(cert), windows)
    if (withKnowledge) await checkKnowledge(origin)
  }
  if (cmd === 'stop') return compose(['stop', 'gateway', 'api', 'web', 'knowledge-worker', ...data])
  function verifyIsolation() {
    const config = JSON.parse(compose(['config', '--format', 'json'], true))
    assert.ok((drill && project === sandbox) || /^hos-restore-[a-f0-9]{12}$/.test(project))
    assert.equal(config.name, project)
    for (const key of ['pgdata', 'objects', 'redisdata']) {
      const volume = config.volumes[key]
      assert.ok(!volume.external && volume.name === project + '_' + key, '演练数据卷未隔离')
    }
    const api = config.services.api.environment
    assert.ok(
      !api.HOS_QQ_SMTP_CODE &&
        !api.HOS_RESEND_API_KEY &&
        api.HOS_PORTAL_KEY === conf.HOS_PORTAL_KEY,
    )
  }
  function migrate() {
    // 8.4 的表定义使用 vector 类型，关闭向量计算也必须预先安装扩展。
    compose([
      'exec',
      '-T',
      'postgres',
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'hos_owner',
      '-d',
      'hos',
      '-c',
      "DO $$ BEGIN IF current_setting('server_version_num')::int/10000 <> 17 THEN RAISE EXCEPTION '需要 PostgreSQL 17'; END IF; END $$; CREATE EXTENSION IF NOT EXISTS vector; SELECT '[1,0]'::vector <-> '[1,0]'::vector;",
    ])
    once('bucket-init')
    once('migrate')
    if (knowledge) once('knowledge-init')
    once('bootstrap')
    if (knowledgeUpgrade) {
      const migrations = compose(
        [
          'exec', '-T', 'postgres', 'psql', '-X', '-At', '-U', 'hos_owner', '-d', 'hos', '-c',
          'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
        ],
        true,
      ).split(/\r?\n/)
      assert.ok(migrations.includes('202612290002_knowledge_release'), '知识库发布迁移尚未完成')
      if (evidence.migrations) assert.deepEqual(migrations, evidence.migrations, '迁移清单不一致')
      evidence.migrations = migrations
    }
  }
  function rebuildReplica(migrated) {
    verifyIsolation()
    assert.match(project, /^hos-restore-[a-f0-9]{12}$/)
    const run = ['run', '--rm', '--no-deps', '-T', '-e', 'HOS_RESTORE_PROJECT=' + project]
    const script = ['node', 'infra/deploy/knowledge-drill.mjs']
    const id = compose([...run, 'api', ...script], true)
    if (id === 'empty') {
      evidence.reindex = '无可用样本'
      return console.log('隔离库暂无已索引文档，跳过已有文档重建。')
    }
    assert.ok(/^[a-f0-9-]{36}$/.test(id), '未获得隔离任务编号')
    compose([...run, 'knowledge-worker', ...script, id])
    const rebuilt = reports()
    for (const key of [
      'knowledge_citations',
      'knowledge_permissions',
      'knowledge_messages',
      'knowledge_documents',
    ])
      assert.deepEqual(rebuilt.business[key], migrated.business[key], '重建索引影响原始引用或授权')
    assert.deepEqual(rebuilt.knowledge, migrated.knowledge)
    evidence.reindex = '抽样重建通过'
  }
  async function restore(arg, candidate) {
    if (!(drill ? arg === sandbox : /^snapshot-\d{13}$/.test(arg)))
      throw new Error('请指定备份编号')
    const { signature, ...meta } = JSON.parse(read(join(backups, arg + '.json')))
    if (signature !== sign(meta)) throw new Error('备份清单校验失败')
    if (
      meta.sum !== (await hash(join(backups, arg + '.tgz'))) ||
      meta.key !== createHash('sha256').update(conf.HOS_PORTAL_KEY).digest('hex')
    )
      throw new Error('备份摘要或患者密钥不匹配')
    version = meta.version
    project = 'hos-restore-' + random(6)
    verifyIsolation()
    console.log('隔离恢复项目', project)
    const started = Date.now()
    try {
      once(
        'recover',
        'test -z "$(ls -A /pg)" && test -z "$(ls -A /objects)" && tar -xzf /backup/' +
          arg +
          '.tgz -C / pg objects',
      )
      up('postgres', 'minio')
      once('api', 'node', 'packages/database/verify.mjs')
      if (drill) drillObject(false)
      if (JSON.stringify(meta.report) !== JSON.stringify(reports()))
        throw new Error('恢复核对结果不一致')
      console.log('备份时间', meta.at, '恢复核对通过，耗时（秒）', (Date.now() - started) / 1000)
      if (drill && knowledge && !candidate) rebuildReplica(meta.report)
      if (candidate) {
        version = candidate
        if (!Object.hasOwn(meta.report, 'business')) {
          checkRestoredBaseline(meta.baseline, reports(candidate, '--baseline'))
          console.log('旧版冷备与隔离恢复库逐表核对通过。')
        }
        migrate()
        const migrated = reports()
        checkUpgrade(meta.report, migrated, meta.baseline)
        checkKnowledgeUpgrade(meta.report, migrated)
        if (knowledge) rebuildReplica(migrated)
        evidence.restoreProject = project
        evidence.restoreMs = Date.now() - started
        evidence.documentVersions = migrated.knowledge.versions
        console.log('隔离库升级、窗口排班约束与原有业务核对通过。')
        return migrated
      }
    } finally {
      if (drill) compose(['down', '--volumes'])
      else compose(['stop', 'postgres', 'minio'])
    }
    return
  }
  async function backup(resume = true, candidate) {
    if (!active.current) throw new Error('未发现已部署版本')
    const id = drill ? sandbox : 'snapshot-' + Date.now()
    try {
      compose(['stop', 'gateway', 'web', 'api', 'knowledge-worker'])
      const report = reports()
      // 旧镜像仅能生成附件和账务汇总。保留其原始格式，补充摘要与清单一起签名。
      let baseline
      if (candidate) {
        if (!Object.hasOwn(report, 'business')) {
          console.log('检测到旧版核对清单，正在只读采集迁移前业务表摘要。')
          baseline = reports(candidate, '--baseline')
        }
        checkBaseline(baseline ?? report.business)
      }
      compose(['stop', '-t', '90', 'postgres', 'minio'])
      const at = new Date().toISOString()
      once(
        'snapshot',
        'test -s /pg/PG_VERSION && test -d /objects/.minio.sys && test ! -e /backup/' +
          id +
          '.tgz && tar -czf /backup/' +
          id +
          '.tgz -C / pg objects',
      )
      const sum = await hash(join(backups, id + '.tgz'))
      const meta = {
        at,
        version,
        report,
        ...(baseline ? { baseline } : {}),
        sum,
        key: createHash('sha256').update(conf.HOS_PORTAL_KEY).digest('hex'),
      }
      save(join(backups, id + '.json'), JSON.stringify({ ...meta, signature: sign(meta) }))
      console.log('冷备完成', id, at)
    } finally {
      if (resume) {
        up(...data)
        await start()
      }
    }
    return id
  }
  if (cmd === 'restore') return restore(arg)
  if (cmd === 'backup') return backup()
  const x = new X509Certificate(read(cert))
  if (
    !x.checkPrivateKey(createPrivateKey(read(key))) ||
    !x.checkHost('localhost') ||
    Date.parse(x.validTo) <= Date.now() ||
    Date.parse(x.validFrom) > Date.now()
  )
    throw new Error('本机证书、私钥或有效期不匹配')
  if (!/^\d+$/.test(conf.HOS_HTTPS_PORT) || origin !== 'https://localhost:' + conf.HOS_HTTPS_PORT)
    throw new Error('部署命令仅支持本机 HTTPS 地址且端口必须一致')
  for (const k of [
    'POSTGRES_PASSWORD',
    'HOS_DB_PASSWORD',
    'REDIS_PASSWORD',
    'MINIO_ROOT_PASSWORD',
    'STORAGE_PASSWORD',
    'HOS_PORTAL_KEY',
  ])
    if (!/^[a-f0-9]{64}$/.test(conf[k])) throw new Error(k + ' 配置错误')
  const qqCode = conf.HOS_QQ_SMTP_CODE?.trim()
  if (qqCode && conf.HOS_RESEND_API_KEY) throw new Error('QQ 邮箱和 Resend 只能启用一种')
  if (!!conf.HOS_EMAIL_FROM !== !!(conf.HOS_RESEND_API_KEY || qqCode))
    throw new Error('邮件配置不完整')
  if (
    qqCode &&
    (!/^[a-z0-9._-]+@qq\.com$/i.test(conf.HOS_EMAIL_FROM) || !/^[a-z0-9]{16}$/i.test(qqCode))
  )
    throw new Error('请核对 QQ 发件邮箱和 16 位授权码')
  if (cmd === 'init') return
  if (cmd === 'verify') {
    const target =
      arg === 'local'
        ? 'https://localhost:' + (conf.HOS_LOCAL_HTTPS_PORT || conf.HOS_HTTPS_PORT)
        : origin
    console.log('正在验证', target)
    await smoke(target, read(cert), arg === 'windows' || arg === 'knowledge')
    if (arg === 'knowledge') await checkKnowledge(target)
    return
  }
  compose(['config', '--quiet'])
  if (checkOnly || drill || windowUpgrade || cmd === 'up' || cmd === 'knowledge-image') {
    const { services } = JSON.parse(compose(['config', '--format', 'json'], true))
    checkKnowledgeConfig(conf, services, knowledgeUpgrade || (checkOnly && arg === 'knowledge'))
    if (
      (drill || cmd === 'up' || windowUpgrade || arg === 'knowledge') &&
      (!conf.HOS_POSTGRES_IMAGE || services.postgres.image === 'postgres:17-alpine')
    )
      throw Error(
        '请先将 HOS_POSTGRES_IMAGE 配置为兼容原数据卷且包含 pgvector 的 PostgreSQL 17 镜像',
      )
    const ports = Object.values(services).flatMap((s) => s.ports || [])
    if (
      ports.length !== 1 ||
      ports[0].host_ip !== '127.0.0.1' ||
      ports[0].target !== 443 ||
      String(ports[0].published) !== conf.HOS_HTTPS_PORT ||
      !services.gateway.ports
    )
      throw new Error('网关端口或服务隔离错误')
    if (
      new URL(services.api.environment.DATABASE_URL).username !== 'hos_app' ||
      new URL(services.migrate.environment.DATABASE_URL).username !== 'hos_owner' ||
      services.api.environment.MINIO_ROOT_PASSWORD ||
      services.web.environment?.DATABASE_URL
    )
      throw new Error('服务凭据隔离错误')
  }
  if (drill) verifyIsolation()
  if (checkOnly) return console.log('部署配置、密钥格式、证书和 Compose 解析通过。')
  if (cmd === 'knowledge-image') {
    if (conf.HOS_POSTGRES_IMAGE !== localVectorImage)
      return console.log('保留指定的 PostgreSQL 镜像，下一步在隔离卷验证扩展。')
    const build = spawnSync(
      'docker',
      ['build', '--tag', localVectorImage, 'infra/postgres'],
      { windowsHide: true, stdio: 'inherit' },
    )
    assert.equal(build.status, 0, '向量数据库镜像构建失败，未切换正式服务')
    return
  }
  if (cmd === 'up' || drill || windowUpgrade) {
    if (windowUpgrade) {
      assert.match(active.current ?? '', /^r\d{13}$/, '未找到已发布版本，不能执行原库升级')
      for (const volume of ['pgdata', 'objects', 'redisdata']) {
        const name = project + '_' + volume
        const info = spawnSync('docker', ['volume', 'inspect', '--format', '{{.Name}}', name], {
          encoding: 'utf8',
          windowsHide: true,
        })
        assert.ok(
          info.status === 0 && info.stdout.trim() === name,
          '找不到原有数据卷 ' + name + '，已中止，避免在空卷中初始化',
        )
      }
    }
    if (drill && !/^r\d{13}$/.test(active.current)) throw new Error('缺少已发布的回退版本')
    version = drill ? sandbox : 'r' + Date.now()
    // 分次交给 BuildKit，避免多个镜像同时压缩和解包。所有构建成功后再停旧服务。
    for (const target of ['migrate', 'api', 'web']) {
      console.log('正在构建镜像', target)
      try {
        compose(['build', target])
      } catch {
        throw new Error(
          '构建 ' +
            target +
            ' 镜像失败，尚未进入迁移。若出现 EOF，请确认 Docker Desktop 引擎恢复后重跑 npm run deploy:up，已有构建缓存会复用。',
        )
      }
    }
    const prepare = () => {
      up(...data)
      migrate()
      return reports()
    }
    if (drill) {
      console.log('独立演练项目', sandbox, origin)
      try {
        prepare()
        drillObject(true)
        once(
          'api',
          'node',
          '-e',
          `
          const db = new (require('@prisma/client').PrismaClient)()
          db.hospital.findFirstOrThrow().then(h => db.patient.create({data:{
            hospitalId:h.id,number:'P90001',name:'恢复测试患者',sex:'未知',age:32
          }})).finally(()=>db.$disconnect())`,
        )
        if (knowledge) drillKnowledge('create')
        await start()
        if (knowledge) drillKnowledge('verify')
        const baseline = reports().business
        assert.equal(baseline.patients.total, '1')
        await backup()
        assert.deepEqual(reports().business, baseline)
        try {
          await restore(sandbox)
        } finally {
          project = sandbox
        }
        compose(['stop', 'redis'])
        const degraded = await checkUrl(origin, read(cert), '/api/v1/health/ready')
        assert.equal(JSON.parse(degraded.data).data.degraded, true)
        up('redis')
        if (knowledge) {
          compose(['stop', 'minio'])
          compose([
            'run',
            '--rm',
            '--no-deps',
            '-T',
            'api',
            'node',
            '-e',
            `
            const {privateStore}=require('./apps/api/dist/modules/knowledge/files.js')
            privateStore().then(()=>{process.exitCode=1}).catch(()=>{})
          `,
          ])
          up('minio', 'knowledge-worker')
          await checkKnowledge(origin)
        }
        await smoke(origin, read(cert))
        for (version of [active.current, sandbox]) {
          once('api', 'node', 'packages/database/verify.mjs')
          compose(['stop', 'gateway', 'web', 'api', 'knowledge-worker'])
          disableKnowledge = version !== sandbox
          await start()
        }
        assert.deepEqual(reports().business, baseline)
        drillObject(false)
        console.log('独立 Docker 冷备恢复、缓存断连恢复、回退与切回、重启数据核对通过。')
      } finally {
        project = sandbox
        version = sandbox
        verifyIsolation()
        compose(['down', '--volumes'])
        for (const suffix of ['.tgz', '.json']) {
          const path = join(backups, sandbox + suffix)
          if (existsSync(path)) unlinkSync(path)
        }
      }
      return
    }
    if (windowUpgrade) {
      const candidate = version
      version = active.current
      const running = compose(['ps', '--services', '--status', 'running'], true).split(/\s+/)
      // 原库冷备前不得用候选镜像重建数据库容器。
      compose(['up', '-d', '--no-recreate', '--wait', ...data])
      const snapshot = await publishWindows({
        backup: () => backup(false, candidate),
        rehearse: async (id) => {
          try {
            return await restore(id, candidate)
          } finally {
            project = 'hos-release'
            version = active.current
          }
        },
        resume: async () => {
          compose(['up', '-d', '--no-recreate', '--wait', ...data])
          if (running.includes('gateway'))
            compose([
              'start',
              ...running.filter((x) => ['api', 'web', 'gateway', 'knowledge-worker'].includes(x)),
            ])
          else {
            const workers = running.filter(
              (s) => s === 'api' || s === 'web' || s === 'knowledge-worker',
            )
            if (workers.length) up(...workers)
          }
        },
        migrate: () => {
          version = candidate
          if (staged && Object.keys(changes).length) {
            assert.ok(read(file) === original, '演练期间配置已变化，请重新预检')
            const updated = mergeSettings(original, changes)
            const parsed = parseEnv(updated)
            assert.ok(Object.keys(conf).every((key) => conf[key] === parsed[key]), '候选配置核对失败')
            const next = file + '.' + candidate
            save(next, updated)
            renameSync(next, file)
          }
          return prepare()
        },
        verify: () => start(true),
        record: (id) => {
          const temp = state + '.' + candidate
          if (knowledgeUpgrade) {
            const receipt = {
              ...evidence, at: new Date().toISOString(), previous: active.current,
              current: candidate, snapshot: id, pilot: conf.KNOWLEDGE_PILOT_DEPARTMENTS || '',
              patient: conf.KNOWLEDGE_PATIENT_ENABLED === '1', qa: conf.KNOWLEDGE_QA_ENABLED !== '0',
              checks: ['冷备恢复', '正式库比对', '网关与匿名访问', '后台任务心跳'],
            }
            save(join(backups, candidate + '-knowledge.json'), JSON.stringify({ ...receipt, signature: sign(receipt) }))
          }
          save(
            temp,
            JSON.stringify({
              current: candidate,
              previous: active.current,
              snapshot: id,
              knowledge,
            }),
          )
          renameSync(temp, state)
        },
        stop: (id) => {
          console.error('升级未通过，保留旧版本登记和冷备 ' + id + '。请先核查迁移状态再恢复服务。')
          compose(['stop', 'gateway', 'api', 'web', 'knowledge-worker'])
        },
      })
      console.log(
        knowledgeUpgrade ? '知识库升级和上线检查通过' : '收费窗口升级和上线检查通过',
        version,
        origin,
        '冷备',
        snapshot,
      )
      return
    }
    if (active.current && knowledge)
      throw Error('已有部署请使用 npm run deploy:phase810 进行冷备和演练后升级')
    if (active.current) compose(['stop', 'gateway', 'web', 'api', 'knowledge-worker'])
    prepare()
  } else if (cmd === 'rollback' && arg === 'current') {
    if (!active.current) throw new Error('没有已验证的版本')
    up(...data)
    once('api', 'node', 'packages/database/verify.mjs')
    return start()
  } else if (cmd === 'rollback') {
    if (!active.previous) throw new Error('没有可回退版本')
    version = active.previous
    once('api', 'node', 'packages/database/verify.mjs')
    compose(['stop', 'gateway', 'web', 'api', 'knowledge-worker'])
  } else throw new Error('未知部署命令')
  await start()
  writeFileSync(
    state,
    JSON.stringify({
      current: version,
      previous: active.current,
      knowledge: knowledge && !disableKnowledge,
    }),
  )
  console.log('本机部署完成', version, origin)
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
