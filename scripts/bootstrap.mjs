import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { parseEnv } from 'node:util'
import { startOptionalServices } from './optional-services.mjs'

const mode = process.argv[2]
const schema = 'packages/database/prisma/schema.prisma'
const template = parseEnv(readFileSync('.env.example', 'utf8'))
function run(bin, args, options = {}) {
  return spawnSync(bin, args, { encoding: 'utf8', windowsHide: true, stdio: 'inherit', ...options })
}
function node(...args) {
  if (run(process.execPath, args).status !== 0) throw new Error('初始化步骤失败，请检查上方输出。')
}
function compose(...args) {
  const result = run('docker', ['compose', ...args])
  if (result.status !== 0)
    throw new Error(
      'Docker Compose 执行失败。请运行 npm run doctor 检查环境，并查看 docker compose ps -a。',
    )
}
function engine() {
  return run('docker', ['version', '--format', '{{.Server.Version}}'], {
    stdio: 'pipe',
    timeout: 12000,
  })
}
function checkEngine(start) {
  let result = engine()
  if (result.error?.code === 'ENOENT')
    throw new Error('未找到 Docker 命令，请检查 Docker Desktop 安装和终端环境。')
  if (
    start &&
    process.platform === 'win32' &&
    /dockerDesktopLinuxEngine|docker_engine/i.test(result.stderr) &&
    /cannot find the file|找不到指定的文件/i.test(result.stderr)
  ) {
    console.log('正在等待 Docker Desktop 启动…')
    run('docker', ['desktop', 'start', '--timeout', '90'], { timeout: 95000 })
    result = engine()
  }
  if (result.status !== 0) {
    if (/permission denied|access is denied|拒绝访问/i.test(result.stderr)) {
      throw new Error(
        '当前终端无权访问 Docker 引擎。请在启动 Docker Desktop 的同一 Windows 用户终端运行 docker version，确认有 Server 信息。',
      )
    }
    throw new Error(
      'Docker 引擎不可用。请启动 Docker Desktop 的 Linux 容器引擎，并检查 docker context ls 和 docker version。',
    )
  }
  console.log('Docker 引擎已连接，版本 ' + result.stdout.trim())
}
function validate(env) {
  for (const k of Object.keys(template)) {
    if (!env[k] || /__\w+__/.test(env[k]))
      throw new Error('缺少有效配置 ' + k + '，请核对 .env 文件。')
  }
  // 自动迁移仅面向本仓库的本地 Compose 服务，避免外部连接串被误用。
  for (const [key, secret] of [
    ['DATABASE_URL', 'HOS_DB_PASSWORD'],
    ['MIGRATION_DATABASE_URL', 'POSTGRES_PASSWORD'],
    ['REDIS_URL', 'REDIS_PASSWORD'],
    ['MINIO_ENDPOINT', null],
  ]) {
    const expected = new URL(template[key])
    try {
      const actual = new URL(env[key])
      if (
        actual.protocol !== expected.protocol ||
        !['localhost', '127.0.0.1'].includes(actual.hostname) ||
        actual.port !== expected.port ||
        actual.username !== expected.username ||
        actual.pathname !== expected.pathname ||
        (key.includes('DATABASE') && actual.searchParams.get('schema') !== 'public')
      )
        throw new Error()
      if (secret && decodeURIComponent(actual.password) !== env[secret]) throw new Error()
    } catch {
      throw new Error(
        key + ' 与本地 Compose 配置不一致，请核对主机、端口、库名、账号及密码。不会修改已有数据。',
      )
    }
  }
  // 初始密码仅在 seed.ts 确认数据库为空时校验，避免旧配置阻止已有账号启动。
}

function generate() {
  const generated = 'node_modules/.prisma/client/schema.prisma'
  if (
    !existsSync(generated) ||
    !existsSync('node_modules/.prisma/client/index.js') ||
    readFileSync(generated, 'utf8').replaceAll('\r', '') !==
      readFileSync(schema, 'utf8').replaceAll('\r', '')
  ) {
    node('packages/database/prisma-cli.mjs', 'generate', '--schema', schema)
  }
}

function postgres() {
  compose('up', '-d', '--wait', '--wait-timeout', '120', 'postgres')
  // 首次启动由 PostgreSQL 入口执行，已有卷则在这里补齐缺失的应用角色。
  compose('exec', '-T', 'postgres', 'sh', '/docker-entrypoint-initdb.d/10-hos.sh')
  const check = run('docker', [
    'compose',
    'exec',
    '-T',
    'postgres',
    'sh',
    '-ec',
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qc "SELECT 1" >/dev/null\n' +
      'PGPASSWORD="$HOS_DB_PASSWORD" psql -X -w -h 127.0.0.1 -U hos_app -d "$POSTGRES_DB" -qc "SELECT 1" >/dev/null',
  ])
  if (check.status !== 0)
    throw new Error(
      'PostgreSQL 容器中的账号校验失败。请核对原数据卷对应的 .env 凭据，保留已有数据卷。',
    )
}
function listening(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    function finish(ok) {
      socket.destroy()
      resolve(ok)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(2000, () => finish(false))
  })
}
// 使用匿名会话探测登录后的同一路径，不发送账号、密码或已有会话。
async function workspaceStatus(port) {
  try {
    const response = await globalThis.fetch('http://127.0.0.1:' + port + '/api/v1/me', {
      signal: globalThis.AbortSignal.timeout(5000),
      redirect: 'error',
    })
    const body = await response.json().catch(() => null)
    if (response.status === 401 && body?.code === 'SESSION_INVALID') return '可用'
    return '响应异常（状态码 ' + response.status + '）'
  } catch {
    return '未连接'
  }
}
async function diagnoseApplication() {
  const api = Number(process.env.API_PORT ?? 3100)
  const web = Number(process.env.PORT ?? 3000)
  const [backend, proxy] = await Promise.all([workspaceStatus(api), workspaceStatus(web)])
  console.log('后端工作区接口（' + api + '）' + backend)
  console.log('前端转发（' + web + '）' + proxy)
  if (backend === '未连接' && proxy === '未连接') {
    console.log('应用尚未启动或当前终端无法连接。运行 npm run dev 后可在另一终端再次检查。')
    return true
  }
  if (backend !== '可用') {
    console.error('后端工作区接口不可用，请检查启动终端的接口报错和端口占用。')
    return false
  }
  if (proxy !== '可用') {
    console.error(
      '后端接口可用，但前端转发异常。请确认前端地址和 .env 中的 API_PORT，重启 npm run dev。',
    )
    return false
  }
  return true
}
async function diagnose() {
  let ok = true,
    dbReady = false,
    configReady = false
  try {
    validate(process.env)
    configReady = true
    console.log('本地连接配置一致')
  } catch (e) {
    ok = false
    console.error(e.message)
  }
  try {
    checkEngine(false)
    const containers = run('docker', ['compose', 'ps', '-a', '--quiet'], { stdio: 'pipe' })
    if (containers.status !== 0) {
      throw new Error('无法读取 HOS 容器列表，请运行 docker compose ps -a 查看错误。')
    }
    if (containers.stdout.trim()) {
      compose('ps', '-a')
    } else {
      ok = false
      console.warn('当前 Docker 环境中没有 HOS 容器。诊断不会启动服务。')
      if (configReady) console.warn('请在此终端运行 npm run setup 初始化，然后运行 npm run dev。')
    }
  } catch (e) {
    ok = false
    console.error(e.message)
  }
  await Promise.all(
    [
      ['PostgreSQL', 55432],
      ['Redis', 56379],
      ['MinIO', 59000],
    ].map(async ([name, port]) => {
      const up = await listening(port)
      console.log(name + ' (' + port + ') ' + (up ? '端口可达' : '未连接'))
      if (port === 55432) dbReady = up
      if (!up) ok = false
    }),
  )
  if (
    dbReady &&
    configReady &&
    run(process.execPath, ['packages/database/verify.mjs']).status !== 0
  )
    ok = false
  if (!(await diagnoseApplication())) ok = false
  if (!ok) process.exitCode = 1
}

async function main() {
  if (mode === 'doctor') {
    if (existsSync('.env')) process.loadEnvFile('.env')
    return diagnose()
  }
  if (!['setup', 'dev', 'demo', 'infra'].includes(mode) || process.env.NODE_ENV === 'production')
    throw new Error('仅支持本地开发环境初始化。')
  node('scripts/init-env.mjs')
  process.loadEnvFile('.env')
  if (process.env.NODE_ENV === 'production') throw new Error('禁止初始化生产环境。')
  const demo = mode === 'demo' || (mode === 'dev' && process.env.HOS_LOCAL_DEMO === '1')
  if (demo) {
    console.log('已选择 SQLite 演示库，未连接 PostgreSQL。')
    process.env.HOS_LOCAL_DEMO = '1'
    generate()
    node('scripts/local-database.mjs')
    node('--import', 'tsx', 'scripts/seed.ts', '--demo')
  } else {
    validate(process.env)
    checkEngine(true)
    compose('config', '--quiet')
    postgres()
    if (mode !== 'infra') {
      generate()
      node('packages/database/prisma-cli.mjs', 'migrate', 'deploy', '--schema', schema)
      if (process.env.KNOWLEDGE_VECTOR_ENABLED === '1') node('scripts/knowledge-vector.mjs')
      node('--import', 'tsx', 'scripts/seed.ts')
      node('packages/database/verify.mjs')
      console.log('当前数据库为本机 PostgreSQL。')
    }
    startOptionalServices(run, mode !== 'dev')
  }
  if (mode === 'dev' || mode === 'demo') await import('./serve.mjs')
}
main().catch((error) => {
  console.error('HOS 启动中止。' + error.message)
  if (mode === 'dev')
    console.error('如只需本地演示，可单独执行 npm run dev:demo。演示库与 PostgreSQL 数据相互独立。')
  process.exitCode = 1
})
