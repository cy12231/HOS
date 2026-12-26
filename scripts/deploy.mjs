import { spawnSync } from 'node:child_process'
import { randomBytes, X509Certificate, createPrivateKey, createHash, createHmac } from 'node:crypto'
import {
  existsSync,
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
import { checkUpgrade, publishWindows } from './window-release.mjs'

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
        ].map((k) => k + '=' + random()),
        'HOS_INITIAL_PASSWORD=' + random(9),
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
  const conf = parseEnv(read(file))
  const drill = cmd === 'drill'
  const windowUpgrade = cmd === 'window-upgrade'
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
    ])
      conf[k] = random()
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
    const daemon = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    if (daemon.status !== 0) {
      const restricted =
        process.platform === 'win32' &&
        spawnSync('whoami', ['/groups'], { encoding: 'utf8', windowsHide: true }).stdout?.includes(
          'S-1-16-4096',
        )
      throw new Error(
        restricted
          ? '当前为低完整性会话，无法访问 Docker。请在能读取 Docker 服务端版本的本机终端运行部署命令。'
          : '无法访问本机 Docker 引擎，请检查 Docker Desktop 和当前终端权限。',
      )
    }
  }
  const active = existsSync(state) ? JSON.parse(read(state)) : {}
  let version = active.current || 'check'
  let project = drill ? sandbox : 'hos-release'
  function compose(args, capture = false) {
    const env = { ...process.env }
    for (const k of Object.keys(env))
      if (/^(HOS_|POSTGRES_|MINIO_|REDIS_|STORAGE_|COMPOSE_)/i.test(k)) delete env[k]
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
        ...args,
      ],
      {
        windowsHide: true,
        encoding: 'utf8',
        env: {
          ...env,
          ...(drill ? conf : {}),
          ...(project.startsWith('hos-restore-')
            ? { HOS_EMAIL_FROM: '', HOS_QQ_SMTP_CODE: '', HOS_RESEND_API_KEY: '' }
            : {}),
          HOS_RELEASE: version,
        },
        stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
      },
    )
    if (result.status !== 0)
      throw new Error('Docker Compose 执行失败，请检查引擎权限、容器状态与日志')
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
  const up = (...services) =>
    compose(['up', '-d', '--no-build', '--wait', '--wait-timeout', '180', ...services])
  const data = ['postgres', 'redis', 'minio']
  const reports = () =>
    JSON.parse(
      compose(
        ['run', '--rm', '--no-deps', '-T', 'api', 'node', 'infra/deploy/reconcile.mjs'],
        true,
      ),
    )
  const start = async (windows = false) => {
    up('api', 'web')
    compose(['up', '-d', '--no-deps', '--force-recreate', '--wait', 'gateway'])
    await smoke(origin, read(cert), windows)
  }
  if (cmd === 'stop') return compose(['stop', 'gateway', 'api', 'web', ...data])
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
      if (candidate) {
        version = candidate
        once('migrate')
        once('bootstrap')
        const migrated = reports()
        checkUpgrade(meta.report, migrated)
        console.log('隔离库升级、窗口排班约束与原有业务核对通过。')
        return migrated
      }
    } finally {
      if (drill) compose(['down', '--volumes'])
      else compose(['stop', 'postgres', 'minio'])
    }
    return
  }
  async function backup(resume = true) {
    if (!active.current) throw new Error('未发现已部署版本')
    const id = drill ? sandbox : 'snapshot-' + Date.now()
    try {
      compose(['stop', 'gateway', 'web', 'api'])
      const report = reports()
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
    return smoke(target, read(cert), arg === 'windows')
  }
  compose(['config', '--quiet'])
  if (checkOnly || drill || windowUpgrade) {
    const { services } = JSON.parse(compose(['config', '--format', 'json'], true))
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
      once('bucket-init')
      once('migrate')
      once('bootstrap')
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
        await start()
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
        await smoke(origin, read(cert))
        for (version of [active.current, sandbox]) {
          once('api', 'node', 'packages/database/verify.mjs')
          compose(['stop', 'gateway', 'web', 'api'])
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
      up(...data)
      const snapshot = await publishWindows({
        backup: () => backup(false),
        rehearse: async (id) => {
          try {
            return await restore(id, candidate)
          } finally {
            project = 'hos-release'
            version = active.current
          }
        },
        resume: async () => {
          up(...data)
          if (running.includes('gateway')) await start()
          else {
            const workers = running.filter((s) => s === 'api' || s === 'web')
            if (workers.length) up(...workers)
          }
        },
        migrate: () => {
          version = candidate
          return prepare()
        },
        verify: () => start(true),
        record: (id) => {
          const temp = state + '.' + candidate
          save(temp, JSON.stringify({ current: candidate, previous: active.current, snapshot: id }))
          renameSync(temp, state)
        },
        stop: (id) => {
          console.error('升级未通过，保留旧版本登记和冷备 ' + id + '。请先核查迁移状态再恢复服务。')
          compose(['stop', 'gateway', 'api', 'web'])
        },
      })
      console.log('收费窗口升级和上线检查通过', version, origin, '冷备', snapshot)
      return
    }
    if (active.current) compose(['stop', 'gateway', 'web', 'api'])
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
    compose(['stop', 'gateway', 'web', 'api'])
  } else throw new Error('未知部署命令')
  await start()
  writeFileSync(state, JSON.stringify({ current: version, previous: active.current }))
  console.log('本机部署完成', version, origin)
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
