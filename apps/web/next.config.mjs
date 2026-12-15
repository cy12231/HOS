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
  async rewrites() {
    return [{ source: '/api/:path*', destination: 'http://127.0.0.1:' + port + '/api/:path*' }]
  },
}
