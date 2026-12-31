import test from 'node:test'
import assert from 'node:assert/strict'
import { originalTables } from '../infra/deploy/business-state.mjs'
import {
  checkRestoredBaseline,
  checkWindowRoutes,
  checkWindowAssets,
  checkUpgrade,
  publishWindows,
} from './window-release.mjs'

const before = {
  audits: 10,
  attachments: 0,
  digest: 'empty',
  bills: [{ status: '已缴费', _count: 1, _sum: { amount: 1000 } }],
  payments: [{ channel: '现金', _count: 1, _sum: { amount: 1000 } }],
  refunds: [],
  business: {
    ...Object.fromEntries(originalTables.map((name) => [name, { total: '0', checksum: null }])),
    payment_events: { total: '1', checksum: 'old' },
    patients: { total: '1', checksum: 'same' },
  },
}
function migrated() {
  const report = JSON.parse(JSON.stringify(before))
  report.business.payment_events.checksum = 'new'
  for (const name of [
    'cashier_windows',
    '_CashWindowToUser',
    'cashier_shift_templates',
    'cash_window_schedules',
    'cashier_attendance',
    'cashier_shift_requests',
    'cashier_handovers',
    'cashier_shift_closings',
    'receipt_prints',
  ]) {
    report.business[name] = { total: '0', checksum: null }
  }
  return report
}

test('旧版清单需要独立的冷备摘要，恢复前后及迁移前后均须匹配', () => {
  const { business, ...legacy } = before
  const restored = structuredClone(business)
  checkRestoredBaseline(business, restored)
  checkUpgrade(legacy, migrated(), business)
  for (const invalid of [undefined, null, {}, [], { ...business, patients: undefined }]) {
    assert.throws(() => checkUpgrade(legacy, migrated(), invalid), /升级前业务表/)
  }
  restored.patients.checksum = 'changed'
  assert.throws(() => checkRestoredBaseline(business, restored), /隔离恢复库/)
  assert.throws(() => checkUpgrade(legacy, migrated(), restored), /patients/)
  assert.throws(() => checkUpgrade({ ...legacy, audits: 2 }, migrated(), business), /审计/)
  assert.throws(() => checkUpgrade({ ...before, business: null }, migrated(), business), /升级前/)
})

test('新增列可改变行摘要，旧账务、档案和窗口授权核对不可跳过', () => {
  checkUpgrade(before, migrated())
  for (const alter of [
    (r) => r.payments[0]._sum.amount++,
    (r) => (r.business.payment_events.total = '0'),
    (r) => (r.business.patients.checksum = 'mismatch'),
    (r) => delete r.business._CashWindowToUser,
    (r) => r.refunds.push({ status: '已退款' }),
    (r) => r.audits++,
    (r) => (r.digest = 'mismatch'),
  ]) {
    const report = migrated()
    alter(report)
    assert.throws(() => checkUpgrade(before, report))
  }
})
function scenario(failure) {
  const calls = []
  function step(name) {
    calls.push(name)
    if (failure === name) throw new Error(name)
  }
  const run = () =>
    publishWindows({
      backup: () => {
        step('backup')
        return 'snapshot-test'
      },
      rehearse: (id) => {
        assert.equal(id, 'snapshot-test')
        step('rehearse')
        return migrated()
      },
      resume: () => step('resume'),
      migrate: () => {
        step('migrate')
        const r = migrated()
        if (failure === 'data') r.business.cashier_shift_closings.total = '2'
        return r
      },
      verify: () => step('verify'),
      record: (id) => {
        assert.equal(id, 'snapshot-test')
        step('record')
      },
      stop: (id) => {
        assert.equal(id, 'snapshot-test')
        step('stop')
      },
    })
  return { calls, run }
}
test('升级按冷备、演练、正式迁移、验收、登记的顺序完成', async () => {
  const { calls, run } = scenario()
  assert.equal(await run(), 'snapshot-test')
  assert.deepEqual(calls, ['backup', 'rehearse', 'migrate', 'verify', 'record'])
})
test('冷备或演练失败仅恢复旧服务，不迁移正式库', async () => {
  for (const error of ['backup', 'rehearse']) {
    const { calls, run } = scenario(error)
    await assert.rejects(run)
    assert.equal(calls.at(-1), 'resume')
    assert.ok(!calls.includes('migrate'))
  }
})
test('迁移、数据比对、网关验证或登记失败后均保持停写', async () => {
  for (const error of ['migrate', 'data', 'verify', 'record']) {
    const { calls, run } = scenario(error)
    await assert.rejects(run)
    assert.equal(calls.at(-1), 'stop')
    assert.ok(!calls.includes('resume'))
    if (error !== 'record') assert.ok(!calls.includes('record'))
    if (error === 'data') assert.ok(!calls.includes('verify'))
  }
})
test('收费窗口相关接口均须返回未登录，缺失路由和错误放行均失败', async () => {
  const paths = new Set()
  await checkWindowRoutes(async (p) => {
    paths.add(p)
    return { status: 401 }
  })
  assert.equal(paths.size, 9)
  for (const status of [200, 404, 500]) {
    await assert.rejects(() =>
      checkWindowRoutes(async (p) => ({ status: p.endsWith('window-statistics') ? status : 401 })),
    )
  }
})
test('拒绝未包含新增收费窗口入口的前端版本', () => {
  const names =
    '收费窗口排班 在岗监管 调班审批 交接班记录 窗口运营统计 窗口异常监管 我的排班 上下班签到 调班申请 交接班管理 班结'
  checkWindowAssets(names)
  assert.throws(() => checkWindowAssets(names.replace('窗口异常监管', '')))
})
