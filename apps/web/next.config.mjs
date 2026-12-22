import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { API_PORT } = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8'))
const port = Number(process.env.API_PORT ?? API_PORT ?? 3100)

export default {
  agentRules: false,
  devIndicators: false,
  outputFileTracingRoot: root,
  // Windows 开发机通常同时运行数据库和本地服务，限制构建时的并行内存开销。
  experimental: {
    ...(process.platform === 'win32' ? { cpus: 1 } : {}),
    webpackMemoryOptimizations: true,
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: 'http://127.0.0.1:' + port + '/api/:path*' }]
  },
}
