import { randomBytes } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

let settings = readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
const seedPassword = randomBytes(9).toString('hex')
settings = settings.replaceAll('__SEED__', seedPassword)
for (const key of ['DB_ADMIN', 'DB_APP', 'REDIS', 'MINIO']) {
  settings = settings.replaceAll('__' + key + '__', randomBytes(24).toString('hex'))
}

try {
  writeFileSync(new URL('../.env', import.meta.url), settings, { flag: 'wx', mode: 0o600 })
  console.log('已生成本地开发配置。')
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  const file = new URL('../.env', import.meta.url)
  const env = parseEnv(readFileSync(file, 'utf8'))
  if (env.HOS_SEED_PASSWORD === undefined && !process.env.HOS_SEED_PASSWORD) {
    appendFileSync(
      file,
      '\n# 仅用于本机空开发库首次初始化\nHOS_SEED_PASSWORD=' + seedPassword + '\n',
    )
    console.log('已补充开发库初始登录密码，原有连接配置保持不变。')
  } else console.log('已使用现有 .env 配置。')
}
