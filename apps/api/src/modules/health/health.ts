import { Controller, Get, Header, Inject, Injectable, type OnModuleDestroy } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { demo, openDatabase } from '../operations/database'
import type { HealthReport } from '@hos/contracts'
import { createConnection } from 'node:net'

// 仅探测本地开发环境的 Redis，使用 RESP 长度前缀传递密码。
function pingRedis(endpoint: string): Promise<boolean> {
  const url = new URL(endpoint)
  const password = decodeURIComponent(url.password)
  const auth = '*2\r\n$4\r\nAUTH\r\n$' + Buffer.byteLength(password) + '\r\n' + password + '\r\n'
  return new Promise((resolve) => {
    const socket = createConnection({ host: url.hostname, port: Number(url.port || 6379) })
    const timer = setTimeout(() => finish(false), 2000)
    function finish(ready: boolean) {
      clearTimeout(timer)
      socket.destroy()
      resolve(ready)
    }
    let received = ''
    socket.on('error', () => finish(false))
    socket.on('end', () => finish(false))
    socket.on('connect', () => socket.write(auth + '*1\r\n$4\r\nPING\r\n'))
    socket.on('data', (chunk) => {
      received += chunk.toString()
      if (received.endsWith('+PONG\r\n')) finish(received === '+OK\r\n+PONG\r\n')
      else if (received.includes('-') || received.length > 64) finish(false)
    })
  })
}

@Injectable()
export class HealthService implements OnModuleDestroy {
  private readonly db = openDatabase()

  async check(): Promise<HealthReport> {
    const [db, redis, minio] = await Promise.allSettled([
      Promise.all([
        this.db.role.count(),
        this.db.policy.count(),
        this.db.hospital.count(),
        this.db.user.count({ where: { active: true, role: 'SUPER_ADMIN' } }),
        this.db.session.count(),
      ]),
      pingRedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:56379'),
      fetch(
        new URL('/minio/health/ready', process.env.MINIO_ENDPOINT ?? 'http://127.0.0.1:59000'),
        {
          signal: AbortSignal.timeout(2000),
        },
      ),
    ])
    return {
      checkedAt: new Date().toISOString(),
      databaseMode: demo ? 'sqlite' : 'postgresql',
      services: {
        api: true,
        database:
          db.status === 'fulfilled' &&
          db.value[0] === 4 &&
          db.value[1] === 4 &&
          db.value[2] > 0 &&
          db.value[3] > 0,
        cache: redis.status === 'fulfilled' && redis.value,
        storage: minio.status === 'fulfilled' && minio.value.ok,
      },
    }
  }

  async onModuleDestroy() {
    await this.db.$disconnect()
  }
}

@ApiTags('系统运行状态')
@Controller('health')
export class HealthController {
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '检查应用接口、数据库、缓存及对象存储' })
  @ApiOkResponse({
    description: '检查完成，各依赖可用性以服务字段为准',
    schema: {
      type: 'object',
      required: ['requestId', 'data'],
      properties: {
        requestId: { type: 'string', format: 'uuid' },
        data: {
          type: 'object',
          required: ['checkedAt', 'services', 'databaseMode'],
          properties: {
            checkedAt: { type: 'string', format: 'date-time' },
            databaseMode: { type: 'string', enum: ['sqlite', 'postgresql'] },
            services: {
              type: 'object',
              required: ['api', 'database', 'cache', 'storage'],
              properties: {
                api: { type: 'boolean', description: '应用接口' },
                database: { type: 'boolean', description: '数据库、业务表及初始账号' },
                cache: { type: 'boolean', description: '缓存' },
                storage: { type: 'boolean', description: '对象存储' },
              },
            },
          },
        },
      },
    },
  })
  report() {
    return this.health.check()
  }
}
