import { request } from 'node:https'
import assert from 'node:assert/strict'
import { checkWindowAssets, checkWindowRoutes } from './window-release.mjs'
export function checkUrl(origin, ca, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(path, origin),
      { ca, family: 4, method: body ? 'POST' : 'GET', headers, timeout: 20000 },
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
    req.on('timeout', () => req.destroy(new Error('访问超时')))
    req.on('error', reject)
    req.end(body)
  })
}
export async function smoke(origin, ca, windows = false) {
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
  const health = await checkUrl(origin, ca, '/api/v1/health/ready')
  assert.equal(health.status, 200, '接口未就绪')
  assert.deepEqual(JSON.parse(health.data).data, { ready: true, degraded: false })
  assert.equal((await checkUrl(origin, ca, '/api/docs')).status, 404, '生产接口文档未关闭')
  assert.equal((await checkUrl(origin, ca, '/api/v1/me')).status, 401, '会话校验不符合预期')
  if (windows) {
    checkWindowAssets(scripts.join('\n'))
    await checkWindowRoutes((path) => checkUrl(origin, ca, path))
  }
  console.log('HTTPS 证书、职工端、患者端、接口就绪、文档关闭和会话校验通过。')
}
