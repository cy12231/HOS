import { Access, Problem } from '../operations/access'
import { measurements } from './metrics'
import type { Request } from 'express'
import { Controller, Get, Req, Inject, Injectable, type OnModuleDestroy } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { demo, openDatabase } from '../operations/database'
import type { HealthReport } from '@hos/contracts'
import Redis from 'ioredis'

async function pingRedis(endpoint: string) {
  const client = new Redis(endpoint, {
    connectTimeout: 1200,
    commandTimeout: 1800,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  })
  client.on('error', () => {})
  try {
    return (await client.ping()) === 'PONG'
  } finally {
    client.disconnect()
  }
}

// 系统运行状态检查服务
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
          db.value[0] === 5 &&
          db.value[1] === 5 &&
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
  constructor(
    @Inject(HealthService) private readonly health: HealthService,
    @Inject(Access) private readonly access: Access,
  ) {}
  private last?: HealthReport['services']
  private readonly changes: { key: string; ready: boolean; time: string }[] = []
  @Get('live') live() {
    return { alive: true }
  }
  private async probe() {
    const result = await this.health.check()
    for (const [key, ready] of Object.entries(result.services)) {
      if (
        (this.last && this.last[key as keyof HealthReport['services']] !== ready) ||
        (!this.last && !ready)
      )
        this.changes.unshift({ key, ready, time: result.checkedAt })
    }
    this.changes.splice(12)
    this.last = result.services
    return result
  }
  @Get(['', 'ready']) async report() {
    const { services } = await this.probe()
    if (!services.database) throw new Problem('服务暂未就绪', 503)
    return { ready: true, degraded: !services.cache || !services.storage }
  }
  @Get('details') details(@Req() req: Request) {
    return this.access.run(req, '运行监控', '查看运行监控', async (c) => {
      const report = await this.probe()
      const pending = await c.tx.bill.count({ where: { status: { in: ['待退款', '待核对'] } } })
      const pool = demo
        ? null
        : (
            await c.tx.$queryRawUnsafe<{ connections: number }[]>(
              'SELECT count(*)::int AS connections FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user',
            )
          )[0]?.connections
      return { ...report, metrics: { ...measurements(), pending, pool }, changes: this.changes }
    })
  }
}
