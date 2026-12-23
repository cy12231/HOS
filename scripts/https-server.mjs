import { createServer } from 'node:https'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'

// 只绑定回环接口。本机预发布和一次性演练共享相同的 TLS 与路由逻辑。
export async function serveLocal({ cert, key, port = 0, root = process.cwd() }) {
  const { default: next } = await import('next')
  const web = next({ dev: false, dir: resolve(root, 'apps/web'), hostname: 'localhost' })
  let api, server
  async function close() {
    if (server?.listening) {
      const stopped = once(server, 'close')
      server.close()
      server.closeIdleConnections()
      await stopped
    }
    await api?.close()
    await web.close()
  }
  try {
    await web.prepare()
    const handle = web.getRequestHandler()
    const { createApp } = await import(pathToFileURL(resolve(root, 'apps/api/dist/main.js')).href)
    api = await createApp()
    api.useLogger(false)
    await api.init()
    const backend = api.getHttpAdapter().getInstance()
    server = createServer({ cert, key, minVersion: 'TLSv1.2' }, (req, res) => {
      if (req.headers.host !== new URL(process.env.HOS_WEB_ORIGIN).host)
        return res.writeHead(421).end()
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('Referrer-Policy', 'same-origin')
      if (req.url.startsWith('/api/')) return backend(req, res)
      return handle(req, res)
    })
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    const origin = (process.env.HOS_WEB_ORIGIN = 'https://localhost:' + server.address().port)
    return { origin, close }
  } catch (e) {
    await close()
    throw e
  }
}
