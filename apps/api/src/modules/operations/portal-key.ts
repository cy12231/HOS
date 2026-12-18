import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
let secret: Buffer | undefined
export function key() {
  if (secret) return secret
  let value = process.env.HOS_PORTAL_KEY
  if (!value && process.env.NODE_ENV !== 'production') {
    const file = resolve(__dirname, '../../../../../.hos-portal.key')
    if (!existsSync(file))
      try {
        writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
      } catch (e) {
        if (!existsSync(file)) throw e
      }
    value = readFileSync(file, 'utf8').trim()
  }
  if (!value || !/^[a-f0-9]{64}$/i.test(value)) throw new Error('请配置患者服务密钥')
  return (secret = Buffer.from(value, 'hex'))
}
export function fingerprint(type: string, value: string) {
  return createHmac('sha256', key())
    .update(type + ':' + value)
    .digest('hex')
}
