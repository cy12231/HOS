import { performance } from 'node:perf_hooks'
import type { Response } from 'express'

// 系统运行状态检查服务
const samples: { ms: number; status: number }[] = []
let auditFailures = 0
export function auditFailed() {
  auditFailures++
}
// 观察系统运行状态
export function observe(res: Response) {
  const start = performance.now()
  res.once('finish', () => {
    samples.push({ ms: performance.now() - start, status: res.statusCode })
    if (samples.length > 500) samples.shift()
  })
}
// 获取系统运行状态测量值
export function measurements() {
  const sorted = samples.map((x) => x.ms).sort((a, b) => a - b)
  const count = samples.length
  return {
    count,
    p95: Math.round(sorted[Math.ceil(count * 0.95) - 1] ?? 0),
    errors: samples.filter((x) => x.status >= 500).length,
    denied: samples.filter((x) => x.status === 401 || x.status === 403).length,
    auditFailures,
  }
}
