import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import test from 'node:test'
import { checkUrl, smoke } from './release-health.mjs'

const tls = 'infra/deploy/private/tls/'
const options = {
  skip: ['fullchain.pem', 'privkey.pem'].every((name) => existsSync(tls + name))
    ? false
    : '未初始化本机部署证书',
}

async function gateway(t, serve) {
  const cert = readFileSync(tls + 'fullchain.pem')
  const server = createServer({ cert, key: readFileSync(tls + 'privkey.pem') }, serve)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { server, origin: 'https://localhost:' + server.address().port, cert }
}

test('网关切换后使用独立 HTTPS 连接，不复用已关闭的套接字', options, async (t) => {
  let connections = 0
  const { server, origin, cert } = await gateway(t, (_req, res) => res.end('ok'))
  server.on('secureConnection', () => connections++)
  for (let n = 1; n <= 3; n++) {
    assert.equal((await checkUrl(origin, cert, '/')).data, 'ok')
    assert.equal(connections, n)
    server.closeAllConnections()
  }
})

test('就绪检查可从连接重置和上游短暂不可用恢复，再核验页面和接口', options, async (t) => {
  let probes = 0
  const { origin, cert } = await gateway(t, (req, res) => {
    if (req.url === '/api/v1/health/ready') {
      probes++
      if (probes === 1) return req.socket.destroy()
      if (probes === 2) return res.writeHead(502).end()
      return res.end(JSON.stringify({ data: { ready: true, degraded: false } }))
    }
    if (req.url === '/api/docs') return res.writeHead(404).end()
    if (req.url === '/api/v1/me') return res.writeHead(401).end()
    if (req.url === '/_next/static/app.js')
      return res.writeHead(200, { 'content-type': 'application/javascript' }).end('void 0')
    res.writeHead(200, { 'content-type': 'text/html' }).end('<script src="/_next/static/app.js"></script>')
  })
  await smoke(origin, cert)
  assert.equal(probes, 3)
})

test('拒绝错误证书，不重放登录请求，错误信息不含查询参数', options, async (t) => {
  let calls = 0
  const { origin, cert } = await gateway(t, (req) => {
    calls++
    req.socket.destroy()
  })
  await assert.rejects(checkUrl(origin, [], '/'), /第 1 次/)
  assert.equal(calls, 0)
  await assert.rejects(checkUrl(origin, cert, '/api/v1/auth/login?hidden=1', {}, '{}'), (error) => {
    assert.match(error.message, /第 1 次.*ECONNRESET/)
    assert.doesNotMatch(error.message, /hidden/)
    return true
  })
  assert.equal(calls, 1)
})

test('持续断连达到重试上限后阻止切换', options, async (t) => {
  let calls = 0
  const { origin, cert } = await gateway(t, (req) => {
    calls++
    req.socket.destroy()
  })
  await assert.rejects(checkUrl(origin, cert, '/'), /第 5 次.*ECONNRESET/)
  assert.equal(calls, 5)
})
