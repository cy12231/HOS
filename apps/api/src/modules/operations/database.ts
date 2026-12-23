import { Injectable, type OnModuleDestroy } from '@nestjs/common'
import { PrismaClient } from '@prisma/client'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

export const demo = process.env.HOS_LOCAL_DEMO === '1' && process.env.NODE_ENV !== 'production'
// 仅隔离联调记录查询次数，不保存语句、参数或业务数据。
let queries = 0
export function queryCount() {
  return queries
}
export function openDatabase(): PrismaClient {
  if (!demo && process.env.NODE_ENV === 'test' && process.env.HOS_TEST_REDIS === '1') {
    const client = new PrismaClient({ log: [{ level: 'query', emit: 'event' }] })
    client.$on('query', () => {
      queries++
    })
    return client
  }
  if (!demo) return new PrismaClient()
  const dir = resolve(__dirname, '../../../../../node_modules/.hos-demo')
  const { PrismaClient: LocalClient } = createRequire(__filename)(resolve(dir, 'client'))
  return new LocalClient({
    // SQLite 同时只能有一个写事务。让并发登录和审计在连接池排队，避免互相锁住。
    datasourceUrl:
      'file:' +
      resolve(
        dir,
        process.env.NODE_ENV === 'test' ? 'test-' + process.pid + '.db' : 'local.db',
      ).replaceAll('\\', '/') +
      '?connection_limit=1',
  })
}
@Injectable()
export class Database implements OnModuleDestroy {
  readonly client = openDatabase()
  async onModuleDestroy() {
    await this.client.$disconnect()
  }
}

const derive = promisify(scrypt)
export async function hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
  const key = (await derive(password, salt, 64)) as Buffer
  return salt + ':' + key.toString('hex')
}
export async function matches(password: string, stored: string) {
  const actual = await hashPassword(password, stored.split(':')[0])
  return (
    actual.length === stored.length && timingSafeEqual(Buffer.from(actual), Buffer.from(stored))
  )
}
export function localDay(at = new Date()) {
  return new Date(at.getTime() + 8 * 3600000).toISOString().slice(0, 10)
}
export function midnight(day: string) {
  return new Date(day + 'T00:00:00+08:00')
}
