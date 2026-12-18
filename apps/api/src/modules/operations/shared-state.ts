import { Injectable, type OnModuleDestroy } from '@nestjs/common'
import Redis from 'ioredis'
import { createHash } from 'node:crypto'
import { Problem, check } from './problem'
import { demo } from './database'
import { fingerprint } from './portal-key'

const countScript = `
local n=redis.call('INCR',KEYS[1])
if n==1 then redis.call('EXPIRE',KEYS[1],60) end
return n`
const consumeScript = `
local hash=redis.call('HGET',KEYS[1],'hash')
if not hash then return 0 end
if hash==ARGV[1] then redis.call('DEL',KEYS[1]);return 1 end
if redis.call('HINCRBY',KEYS[1],'errors',1)>=5 then redis.call('DEL',KEYS[1]) end
return 0`
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

// 只有离线演示和独立单测使用本地存储。运行中 Redis 中断不得切换到另一套验证状态。
@Injectable()
export class SharedState implements OnModuleDestroy {
  private readonly local = demo || (process.env.NODE_ENV === 'test' && !process.env.HOS_TEST_REDIS)
  private readonly memory = new Map<string, { expires: number; count: number; hash?: string }>()
  private client?: Redis
  private async shared<T>(fn: (r: Redis) => Promise<T>) {
    try {
      if (!this.client || this.client.status === 'end') {
        const url = process.env.REDIS_URL
        if (!url) throw new Error()
        const db = new URL(process.env.DATABASE_URL!)
        const scope = hash(
          db.host + db.pathname + '?' + (db.searchParams.get('schema') ?? 'public'),
        ).slice(0, 16)
        this.client = new Redis(url, {
          connectTimeout: 1200,
          commandTimeout: 1800,
          maxRetriesPerRequest: 0,
          retryStrategy: () => null,
          keyPrefix: 'hos:' + scope + ':',
        })
        this.client.on('error', () => {})
      }
      return await fn(this.client)
    } catch {
      throw new Problem('验证服务暂不可用，请稍后重试', 503)
    }
  }
  async limit(key: string, max: number) {
    const id = 'rate:' + hash(key)
    let count: number
    if (this.local) {
      const now = Date.now()
      for (const [k, v] of this.memory) if (v.expires <= now) this.memory.delete(k)
      const item = this.memory.get(id) ?? { count: 0, expires: now + 60000 }
      this.memory.set(id, item)
      count = ++item.count
    } else count = Number(await this.shared((r) => r.eval(countScript, 1, id)))
    check(count <= max, 429, '尝试次数过多，请稍后再试')
  }
  async clear(key: string) {
    const id = 'rate:' + hash(key)
    if (this.local) this.memory.delete(id)
    else await this.shared((r) => r.del(id))
  }
  async issue(key: string, code: string) {
    const id = 'otp:' + hash(key),
      digest = fingerprint('验证码', key + ':' + code)
    if (this.local) this.memory.set(id, { expires: Date.now() + 300000, count: 0, hash: digest })
    else
      await this.shared((r) =>
        r.eval(
          "redis.call('HSET',KEYS[1],'hash',ARGV[1],'errors',0);return redis.call('EXPIRE',KEYS[1],300)",
          1,
          id,
          digest,
        ),
      )
  }
  async verify(key: string, value: unknown) {
    const id = 'otp:' + hash(key),
      digest = fingerprint('验证码', key + ':' + (typeof value === 'string' ? value.trim() : ''))
    let ok = false
    if (this.local) {
      const entry = this.memory.get(id)
      if (entry) {
        ok = entry.expires > Date.now() && entry.hash === digest
        if (ok || ++entry.count >= 5) this.memory.delete(id)
      }
    } else ok = (await this.shared((r) => r.eval(consumeScript, 1, id, digest))) === 1
    check(ok, 400, '验证码不正确或已过期')
  }
  async dictionary<T>(key: string, query: () => Promise<T>): Promise<T> {
    if (this.local) return query()
    const id = 'dict:' + hash(key)
    try {
      const raw = await this.shared((r) => r.get(id))
      if (raw) return JSON.parse(raw) as T
    } catch {
      return query()
    }
    const value = await query()
    await this.shared((r) => r.set(id, JSON.stringify(value), 'EX', 60)).catch(() => undefined)
    return value
  }
  onModuleDestroy() {
    this.client?.disconnect()
  }
}
