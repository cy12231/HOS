// 仅用于离线开发和测试。生产迁移始终使用原始 PostgreSQL 模型。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
const dir = resolve('node_modules/.hos-demo')
mkdirSync(dir, { recursive: true })
const file = resolve(dir, 'schema.prisma')
const schema = readFileSync('packages/database/prisma/schema.prisma', 'utf8')
  .replace('provider = "postgresql"', 'provider = "sqlite"')
  .replace('provider = "prisma-client-js"', 'provider = "prisma-client-js"\n  output = "./client"')
  .replace(/ @db\.(Uuid|Timestamptz\(3\))/g, '')
writeFileSync(file, schema)
const r = spawnSync(
  process.execPath,
  [
    'packages/database/prisma-cli.mjs',
    ...(process.argv.includes('--test') ? ['generate'] : ['db', 'push']),
    '--schema',
    file,
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: 'file:./local.db' },
  },
)
if (r.status !== 0) process.exit(1)
