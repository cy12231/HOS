// 仅用于离线开发和测试。生产迁移始终使用原始 PostgreSQL 模型。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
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
// 旧演示库只增加可空列和查重索引。已有值冲突会回滚，保留原始档案。
const test = process.argv.includes('--test')
const database = resolve(dir, 'local.db')
if (!test && existsSync(database)) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(database)
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const [table, column, index, columns] of [
      [
        'patients',
        'documentHash',
        'patients_hospitalId_documentHash_key',
        '"hospitalId","documentHash"',
      ],
      ['patient_accounts', 'phoneHash', 'patient_accounts_phoneHash_key', '"phoneHash"'],
      ['patient_accounts', 'emailHash', 'patient_accounts_emailHash_key', '"emailHash"'],
    ]) {
      const fields = db.prepare('PRAGMA table_info("' + table + '")').all()
      if (!fields.length) continue
      if (!fields.some((f) => f.name === column))
        db.exec('ALTER TABLE "' + table + '" ADD COLUMN "' + column + '" TEXT')
      db.exec(
        'CREATE UNIQUE INDEX IF NOT EXISTS "' + index + '" ON "' + table + '" (' + columns + ')',
      )
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
const generated = resolve(dir, 'client/schema.prisma')
const current =
  existsSync(generated) &&
  existsSync(resolve(dir, 'client/index.js')) &&
  readFileSync(generated, 'utf8').replace(/\s+/g, '') === schema.replace(/\s+/g, '')
if (test && current) process.exit(0)
const r = spawnSync(
  process.execPath,
  [
    'packages/database/prisma-cli.mjs',
    ...(test ? ['generate'] : ['db', 'push', ...(current ? ['--skip-generate'] : [])]),
    '--schema',
    file,
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: 'file:./local.db' },
  },
)
if (r.status !== 0) process.exit(1)
