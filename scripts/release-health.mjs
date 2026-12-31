import { request } from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { checkWindowAssets, checkWindowRoutes } from './window-release.mjs'
const transient = new Set(['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'ETIMEDOUT'])

function probe(url, ca, headers, body, timeout) {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      // 同一个端口会先后指向不同的网关容器，不能跨版本复用空闲连接。
      { ca, family: 4, agent: false, method: body === undefined ? 'GET' : 'POST', headers, timeout },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          data += chunk
        })
        res.on('error', reject)
        res.on('end', () => resolve({ status: res.statusCode, data, headers: res.headers }))
      },
    )
    req.on('timeout', () => req.destroy(Object.assign(new Error('访问超时'), { code: 'ETIMEDOUT' })))
    req.on('error', reject)
    req.end(body)
  })
}

export async function checkUrl(origin, ca, path, headers = {}, body) {
  const url = new URL(path, origin)
  const readOnly = body === undefined
  const ready = readOnly && url.pathname === '/api/v1/health/ready'
  const attempts = readOnly ? 5 : 1
  for (let n = 1; n <= attempts; n++) {
    let reason
    try {
      const response = await probe(url, ca, headers, body, ready ? 4000 : 20000)
      if (!ready || ![502, 503, 504].includes(response.status)) return response
      reason = 'HTTP ' + response.status
    } catch (error) {
      reason = error.code || error.message
      if (!transient.has(error.code) || n === attempts) {
        throw new Error(`HTTPS 检查失败（${url.pathname}，第 ${n} 次）${reason}`, { cause: error })
      }
    }
    if (n === attempts) throw new Error(`网关就绪检查失败（${url.pathname}）${reason}`)
    console.warn(`HTTPS 检查暂未通过（${url.pathname}，${reason}），将重新连接（${n + 1}/${attempts}）`)
    await delay(250 * 2 ** (n - 1))
  }
}

export async function smoke(origin, ca, windows = false) {
  // nginx -t 只能验证配置，先通过宿主机映射的 HTTPS 端口检查后端。
  const health = await checkUrl(origin, ca, '/api/v1/health/ready')
  assert.equal(health.status, 200, '接口未就绪')
  assert.deepEqual(JSON.parse(health.data).data, { ready: true, degraded: false })
  const assets = new Set()
  const staffAssets = new Set()
  for (const path of ['/', '/patient']) {
    const page = await checkUrl(origin, ca, path)
    assert.equal(page.status, 200, path + ' 无法打开')
    assert.match(page.headers['content-type'], /text\/html/)
    for (const item of page.data.matchAll(
      /(?:src|href)="(\/_next\/static\/[^"]*?\.(?:js|css))"/g,
    )) {
      assets.add(item[1])
      if (path === '/' && item[1].endsWith('.js')) staffAssets.add(item[1])
    }
  }
  assert.ok(assets.size > 0, '未找到前端构建资源')
  const scripts = []
  for (const path of assets) {
    const res = await checkUrl(origin, ca, path)
    assert.equal(res.status, 200, '前端构建资源缺失')
    assert.match(res.headers['content-type'], path.endsWith('.css') ? /text\/css/ : /javascript/)
    if (windows && staffAssets.has(path)) scripts.push(res.data)
  }
  assert.equal((await checkUrl(origin, ca, '/api/docs')).status, 404, '生产接口文档未关闭')
  assert.equal((await checkUrl(origin, ca, '/api/v1/me')).status, 401, '会话校验不符合预期')
  if (windows) {
    checkWindowAssets(scripts.join('\n'))
    await checkWindowRoutes((path) => checkUrl(origin, ca, path))
  }
  console.log('HTTPS 证书、职工端、患者端、接口就绪、文档关闭和会话校验通过。')
}
