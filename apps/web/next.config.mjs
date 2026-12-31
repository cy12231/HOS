import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))

export default {
  ...(process.env.HOS_STANDALONE === '1' ? { output: 'standalone' } : {}),
  agentRules: false,
  devIndicators: false,
  outputFileTracingRoot: root,
  // Windows 开发机通常同时运行数据库和本地服务，限制构建时的并行内存开销。
  experimental: {
    proxyClientMaxBodySize: '21mb',
    ...(process.platform === 'win32' || process.env.HOS_STANDALONE === '1' ? { cpus: 1 } : {}),
    webpackMemoryOptimizations: true,
  },
  async rewrites() {
    if (process.env.HOS_GATEWAY_ONLY === '1') return []
    const env = new URL('../../.env', import.meta.url)
    const file = existsSync(env) ? parseEnv(readFileSync(env, 'utf8')) : {}
    const port = Number(process.env.API_PORT ?? file.API_PORT ?? 3100)
    return [{ source: '/api/:path*', destination: 'http://127.0.0.1:' + port + '/api/:path*' }]
  },
}
