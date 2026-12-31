import assert from 'node:assert/strict'

export const localVectorImage = 'hos-postgres:17-alpine-vector-1.0.0'

// 清理演练卷后仍能看到失败环节。只输出已知服务名，不回显启动参数、SQL 或环境变量。
export function composeFailure(project, args, result) {
  const names = new Set([
    'postgres', 'redis', 'minio', 'bucket-init', 'migrate', 'knowledge-init', 'bootstrap',
    'api', 'web', 'knowledge-worker', 'gateway', 'snapshot', 'recover',
  ])
  const service = args.slice(1).find((arg) => names.has(arg))
  const stage = [args[0], service].filter(Boolean).join(' ')
  let detail = ''
  if (service === 'knowledge-init') {
    const error = result.stderr ?? ''
    const line = error.match(/psql:\/worker\.sql:(\d+):/)?.[1]
    detail = '，知识库任务账号初始化失败'
    if (line) detail += '（worker.sql 第 ' + line + ' 行）'
    if (error.includes('知识库任务账号权限异常')) detail += '，任务账号存在超出允许范围的权限'
    else if (error.includes('password authentication failed')) detail += '，数据库认证未通过'
    else if (error.includes('does not exist')) detail += '，请核对数据库对象和迁移记录'
  }
  return new Error(
    'Docker Compose 执行失败（' + project + '，' + stage + '，退出码 ' +
      (result.status ?? result.signal ?? '未知') + '）' + detail,
  )
}

// 仅首次启用时指定试点科室，保留原有授权和已配置的数据库镜像。
export function candidateSettings(conf) {
  const settings = {}
  if (!conf.HOS_POSTGRES_IMAGE || conf.HOS_POSTGRES_IMAGE === 'postgres:17-alpine')
    settings.HOS_POSTGRES_IMAGE = localVectorImage
  if (conf.KNOWLEDGE_ENABLED !== '1') {
    settings.KNOWLEDGE_ENABLED = '1'
    settings.KNOWLEDGE_PATIENT_ENABLED = '0'
    if (!conf.KNOWLEDGE_PILOT_DEPARTMENTS?.trim()) settings.KNOWLEDGE_PILOT_DEPARTMENTS = 'heart'
  }
  return settings
}

export function mergeSettings(source, changes) {
  let output = source
  for (const [key, value] of Object.entries(changes)) {
    const line = new RegExp('^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=.*$', 'gm')
    const next = key + '=' + value
    output = line.test(output) ? output.replace(line, () => next) : output + '\n' + next + '\n'
  }
  return output
}

// 只检查部署文件的显式值，禁止用终端里的开发凭据补齐生产配置。
export function checkKnowledgeConfig(conf, services, required = false) {
  for (const flag of [
    'KNOWLEDGE_ENABLED',
    'KNOWLEDGE_VECTOR_ENABLED',
    'KNOWLEDGE_PATIENT_ENABLED',
    'KNOWLEDGE_QA_ENABLED',
  ]) {
    if (conf[flag] !== undefined && !['0', '1'].includes(conf[flag]))
      throw Error(flag + ' 只能设置为 0 或 1')
  }
  assert.ok(
    !conf.KNOWLEDGE_EXTERNAL_AI_ENABLED || conf.KNOWLEDGE_EXTERNAL_AI_ENABLED === '0',
    '首版不支持外部模型',
  )
  const enabled = conf.KNOWLEDGE_ENABLED === '1'
  if (required) assert.ok(enabled, '请先在私有部署配置中启用知识库并配置灰度范围')
  if (!enabled) return
  const pilot = conf.KNOWLEDGE_PILOT_DEPARTMENTS?.trim()
  if (pilot) {
    assert.ok(
      pilot.split(',').every((x) => /^[a-zA-Z0-9_-]{1,64}$/.test(x.trim())),
      '请用逗号分隔试点科室编码',
    )
    assert.ok(conf.KNOWLEDGE_PATIENT_ENABLED !== '1', '科室试点期间不能开放患者入口')
  }
  const seen = new Set([
    conf.POSTGRES_PASSWORD,
    conf.HOS_DB_PASSWORD,
    conf.STORAGE_PASSWORD,
    conf.MINIO_ROOT_PASSWORD,
    conf.REDIS_PASSWORD,
    conf.HOS_PORTAL_KEY,
    conf.BACKUP_SIGNING_KEY,
  ])
  for (const name of ['KNOWLEDGE_SECRET_KEY', 'HOS_KNOWLEDGE_WORKER_PASSWORD']) {
    const value = conf[name]
    assert.ok(
      /^[a-f0-9]{64}$/.test(value) && !seen.has(value),
      name + ' 需要独立的 64 位十六进制密钥',
    )
    seen.add(value)
  }
  const worker = services['knowledge-worker']
  const env = worker.environment
  const url = new URL(env.DATABASE_URL)
  assert.ok(
    worker.image === services.api.image &&
      worker.healthcheck &&
      !worker.ports?.length &&
      Object.keys(worker.networks).join() === 'data' &&
      !env.HOS_PORTAL_KEY &&
      !env.MINIO_ROOT_PASSWORD &&
      url.username === 'hos_knowledge_worker' &&
      url.hostname === 'postgres' &&
      url.pathname === '/hos' &&
      url.password === conf.HOS_KNOWLEDGE_WORKER_PASSWORD &&
      env.KNOWLEDGE_SECRET_KEY === conf.KNOWLEDGE_SECRET_KEY &&
      env.KNOWLEDGE_ENABLED === '1' &&
      services.api.environment.KNOWLEDGE_ENABLED === '1',
    '知识库任务服务的版本、凭据或网络隔离不符合要求',
  )
}

export async function checkKnowledgeRoutes(get) {
  for (const path of ['/knowledge', '/patient/knowledge']) {
    const res = await get(path)
    assert.ok(
      res.status === 200 && res.headers['content-type']?.includes('text/html'),
      '知识库页面不可用 ' + path,
    )
  }
  for (const route of [
    'knowledge/bases',
    'knowledge/statistics',
    'knowledge/conversations',
    'patient/knowledge/bases',
  ]) {
    const res = await get('/api/v1/' + route)
    assert.equal(res.status, 401, '知识库接口缺失或匿名访问限制异常 ' + route)
  }
}

export function checkKnowledgeUpgrade(before, after) {
  assert.ok(
    after.knowledge &&
      after.knowledge.versions === Number(after.business.knowledge_document_versions?.total),
    '缺少知识文档摘要核对结果',
  )
  if (before.knowledge)
    assert.deepEqual(before.knowledge, after.knowledge, '知识文档对象与预览摘要变化')
  for (const key of [
    'knowledge_permissions',
    'knowledge_tasks',
    'knowledge_citations',
    'knowledge_chunks',
    'knowledge_usage_events',
  ]) {
    assert.ok(after.business[key]?.total !== undefined, '缺少知识库核对表 ' + key)
  }
}
