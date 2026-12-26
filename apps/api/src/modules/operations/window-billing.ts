import { check, type Tx } from './access'
import { localDay } from './database'

export type Desk = { actor: string; windowId: string; windowName: string; scheduleId?: string }
export const online: Desk = {
  actor: '线上自助',
  windowId: '00000000-0000-4000-8000-000000000000',
  windowName: '线上自助',
}

export const scope = (d: Desk) => ({ actor: d.actor, windowId: d.windowId })

export async function ensureOpen(tx: Tx, d: Desk) {
  if (d === online) return
  check(
    !(await tx.closing.findFirst({ where: { ...scope(d), day: localDay() } })),
    409,
    '今日已日结，请由其他授权人员办理',
  )
}

// 挂号自动认领和手动认领必须使用同一份窗口、人员和班次信息。
export async function claimFor(tx: Tx, d: Desk) {
  await ensureOpen(tx, d)
  return {
    claimedAt: new Date(),
    claimedBy: d.actor,
    claimedWindow: d.windowId,
    claimScheduleId: d.scheduleId ?? null,
  }
}
export const clearClaim = {
  claimedAt: null,
  claimedBy: null,
  claimedWindow: null,
  claimScheduleId: null,
}

export const shiftSelect = {
  select: { shiftName: true, position: true, startAt: true, endAt: true },
} as const
