import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
if (process.argv[2] === 'migrate') {
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('未配置迁移数据库连接')
  process.env.DATABASE_URL = process.env.MIGRATION_DATABASE_URL
}
const manifest = require.resolve('prisma/package.json')
const cli = join(dirname(manifest), require(manifest).bin.prisma)
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  stdio: 'inherit',
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
