import { Inject, Injectable, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common'
import { Database, localDay } from './database'
import { expire } from './registration'

// 分批扫描，不依赖患者打开页面。逐人事务重新校验，避免与付款、报到争用时重复释放。
export async function sweepExpired(db: Database['client'], now = new Date()) {
  const day = localDay(now),
    clock = new Date(+now + 28800000).toISOString().slice(11, 16)
  const rows = await db.registration.findMany({
    where: {
      activeKey: { not: null },
      OR: [
        { status: '待缴费', expiresAt: { lte: now } },
        { status: '待就诊', slot: { OR: [{ day: { lt: day } }, { day, end: { lte: clock } }] } },
      ],
    },
    select: { patientId: true },
    take: 100,
    orderBy: { expiresAt: 'asc' },
  })
  for (const patientId of new Set(rows.map((r) => r.patientId))) {
    try {
      await db.$transaction((tx) => expire(tx, patientId, now), { isolationLevel: 'Serializable' })
    } catch (e) {
      if (!['P2025', 'P2034'].includes((e as { code: string }).code)) throw e
    }
  }
}

@Injectable()
export class Expiry implements OnModuleInit, OnModuleDestroy {
  constructor(@Inject(Database) private readonly db: Database) {}
  private timer?: NodeJS.Timeout
  private running = false
  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return
    this.timer = setInterval(async () => {
      if (this.running) return
      this.running = true
      try {
        await sweepExpired(this.db.client)
      } catch {
        console.warn('挂号到期处理暂时失败，将在下次扫描重试')
      } finally {
        this.running = false
      }
    }, 60000)
    this.timer.unref()
  }
  onModuleDestroy() {
    clearInterval(this.timer)
  }
}
