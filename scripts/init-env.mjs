import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

let settings = readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
for (const key of ['DB_ADMIN', 'DB_APP', 'REDIS', 'MINIO']) {
  settings = settings.replaceAll('__' + key + '__', randomBytes(24).toString('hex'))
}

try {
  writeFileSync(new URL('../.env', import.meta.url), settings, { flag: 'wx', mode: 0o600 })
  console.log('已生成本地开发配置。')
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  console.log('已使用现有 .env 配置。')
}
