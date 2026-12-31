import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { originalTables } from '../infra/deploy/business-state.mjs'

const changes = new Set([
  'billing_orders',
  'payment_events',
  'refund_requests',
  'daily_closings',
  'receipt_prints',
  'cashier_windows',
  'cashier_attendance',
])
const tables = [
  'cashier_windows',
  '_CashWindowToUser',
  'cashier_shift_templates',
  'cash_window_schedules',
  'cashier_attendance',
  'cashier_shift_requests',
  'cashier_handovers',
  'cashier_shift_closings',
  'receipt_prints',
]

export function checkBaseline(business) {
  assert.ok(
    business && typeof business === 'object' && !Array.isArray(business),
    '缺少升级前业务表核对结果，请重新执行冷备升级',
  )
  for (const name of originalTables) {
    const row = business[name]
    assert.ok(
      typeof row?.total === 'string' &&
        /^\d+$/.test(row.total) &&
        (row.total === '0' ? row.checksum === null : typeof row.checksum === 'string'),
      '升级前业务表核对结果缺失或无效，表名 ' + name,
    )
  }
}

export function checkRestoredBaseline(business, restored) {
  checkBaseline(business)
  assert.ok(isDeepStrictEqual(business, restored), '隔离恢复库与冷备前的业务表摘要不一致')
}

export function checkUpgrade(before, after, baseline) {
  const business = Object.hasOwn(before, 'business') ? before.business : baseline
  checkBaseline(business)
  assert.ok(after?.business, '缺少迁移后的业务表核对结果')
  // 新增可空列也会改变整行摘要。对这些表核对行数，另核对账务分组和两次迁移结果。
  for (const name of ['attachments', 'digest', 'audits', 'bills', 'payments', 'refunds']) {
    assert.ok(
      Object.hasOwn(before, name) && isDeepStrictEqual(before[name], after[name]),
      '升级后附件、审计或账务汇总不同，请保持停写并核查',
    )
  }
  for (const [name, previous] of Object.entries(business)) {
    const current = after.business[name]
    assert.ok(
      current &&
        current.total === previous.total &&
        (changes.has(name) || current.checksum === previous.checksum),
      '升级后原有业务数据不一致，表名 ' + name,
    )
  }
  for (const table of tables)
    assert.ok(after.business[table]?.total !== undefined, '缺少收费窗口核对结果 ' + table)
}

export function checkReplica(expected, actual) {
  // 不将任何账务数值或校验摘要输出到部署日志。
  assert.ok(isDeepStrictEqual(expected, actual), '正式库与恢复演练库的迁移结果不一致，禁止切换服务')
}

// 正式迁移开始前可以恢复原服务。之后若核对失败，保持停写，避免旧镜像误用已变更的数据库。
export async function publishWindows({ backup, rehearse, resume, migrate, verify, record, stop }) {
  let snapshot, expected
  try {
    snapshot = await backup()
    expected = await rehearse(snapshot)
    assert.ok(expected?.business, '未取得隔离库迁移核对结果')
  } catch (error) {
    await resume()
    throw error
  }
  try {
    const actual = await migrate()
    checkReplica(expected, actual)
    await verify()
    await record(snapshot)
  } catch (error) {
    await stop(snapshot)
    throw error
  }
  return snapshot
}

export function checkWindowAssets(js) {
  for (const name of [
    '收费窗口排班',
    '在岗监管',
    '调班审批',
    '交接班记录',
    '窗口运营统计',
    '窗口异常监管',
    '我的排班',
    '上下班签到',
    '调班申请',
    '交接班管理',
    '班结',
  ]) {
    assert.ok(js.includes(name), '职工端缺少收费窗口功能 ' + name)
  }
}

export async function checkWindowRoutes(get) {
  const routes = [
    'windows',
    'window-calendar',
    'window-attendance',
    'window-requests',
    'window-closings',
    'window-handovers',
    'window-statistics',
    'window-alerts',
  ].map((x) => '/api/v1/outpatient/' + x)
  routes.push('/api/v1/cashier/windows')
  for (const route of routes) {
    const result = await get(route)
    assert.equal(result.status, 401, '收费窗口接口缺失或匿名访问限制异常 ' + route)
  }
  console.log('收费窗口前端入口和 9 个接口的匿名访问限制通过。')
}
