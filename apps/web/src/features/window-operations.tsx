import { useEffect, useState } from 'react'
import { RefreshCw, AlertTriangle, Clock3, CheckCircle, ClipboardList } from 'lucide-react'
import { useHospital, shiftDay } from './model'
import { useQuery } from './api'
import { displayTime, useClinicalWrite } from './clinical-form'
import { Badge, Editor, Empty, Metrics, Table, Title } from './ui'
import { Stats, Trend, dayOf, money } from './portal'
import { path } from './window-calendar-form'

type Bucket = {
  id: string
  name: string
  received: number
  refunded: number
  net: number
  charges: number
  refunds: number
  shifts: number
  signed: number
  late: number
  early: number
  absent: number
  settled: number
  discrepancies: number
}
type Desk = {
  id: string
  code: string | null
  name: string
  department: string
  departmentId: string
}
type Report = { now: string; desks: Desk[] }
type Summary = Report & {
  total: Bucket
  windows: Bucket[]
  days: Bucket[]
  cashiers: Bucket[]
  channels: Bucket[]
}
type Issue = {
  id: string
  windowId: string
  day: string
  type: string
  cashier: string
  status: '待处理' | '提醒' | '已处理'
  detail: string
  shift?: string
  reviewDay?: string
  startAt?: string
  endAt?: string
  target: string
  action?: { command: 'shiftAbsent' | 'handoverResolve'; id: string; expectedVersion: number }
}
type Monitor = Report & { alerts: Issue[] }
const tabs = { windows: '窗口', cashiers: '收费员', days: '营业日', channels: '支付方式' }
const deskName = (w: Desk) => [w.code, w.name].filter(Boolean).join(' · ')

function Overview({ report }: { report: Summary }) {
  const [tab, setTab] = useState<keyof typeof tabs>('windows')
  const { total: t, days } = report
  const week = days.slice(-7)
  const revenueOnly = tab === 'channels'
  const desks = new Map(report.desks.map((w) => [w.id, w]))
  return (
    <>
      <Stats
        staff
        items={[
          ['收费金额', money(t.received)],
          ['收费笔数', String(t.charges)],
          ['退款金额（' + t.refunds + ' 笔）', money(t.refunded)],
          ['净收金额', money(t.net)],
        ]}
      />
      <div className="wo-overview">
        <section className="panel">
          <h2>{days.length > 7 ? '所选时段最后 7 天' : '每日'}收退费趋势（元）</h2>
          <Trend
            labels={week.map((d) => d.id.slice(5))}
            series={[
              { name: '收费', values: week.map((d) => d.received / 100) },
              { name: '退款', values: week.map((d) => d.refunded / 100) },
            ]}
          />
        </section>
        <section className="panel">
          <h2>出勤与班结</h2>
          {(
            [
              ['排班总数', t.shifts],
              ['已签到', t.signed],
              ['迟到 / 提前签退', t.late + ' / ' + t.early],
              ['确认缺勤', t.absent],
              ['已班结', t.settled],
              ['现金差异班次', t.discrepancies],
            ] as const
          ).map(([label, value]) => (
            <div className="row between wo-line" key={label}>
              <span>{label}</span>
              <b>{value}</b>
            </div>
          ))}
        </section>
      </div>
      <section className="panel">
        <div className="wc-bar">
          <h2>运营明细</h2>
          <div className="wc-toggle">
            {(Object.keys(tabs) as (keyof typeof tabs)[]).map((k) => (
              <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
                {tabs[k]}
              </button>
            ))}
          </div>
        </div>
        {report[tab].length === 0 ? (
          <Empty text="所选条件下暂无记录" />
        ) : (
          <Table
            key={tab}
            columns={[
              tabs[tab],
              '收费笔数',
              '收费金额',
              '退款笔数',
              '退款金额',
              '净收金额',
              ...(revenueOnly
                ? []
                : ['签到 / 排班', '迟到 / 早退', '缺勤', '班结', '现金差异班次']),
            ]}
            rows={report[tab].map((b) => {
              const w = tab === 'windows' ? desks.get(b.id) : undefined
              return {
                id: b.id,
                cells: [
                  w ? (
                    <div className="window-cell">
                      {deskName(w)}
                      <small>{w.department}</small>
                    </div>
                  ) : (
                    b.name
                  ),
                  b.charges,
                  money(b.received),
                  b.refunds,
                  money(b.refunded),
                  <b>{money(b.net)}</b>,
                  ...(revenueOnly
                    ? []
                    : [
                        b.signed + ' / ' + b.shifts,
                        b.late + ' / ' + b.early,
                        b.absent,
                        b.settled,
                        b.discrepancies,
                      ]),
                ],
              }
            })}
          />
        )}
      </section>
    </>
  )
}

function Alerts({ report }: { report: Monitor }) {
  const { allowed, go } = useHospital()
  const save = useClinicalWrite()
  const [status, filter] = useState(''),
    [kind, select] = useState('')
  const [chosen, choose] = useState<Issue>()
  const desks = new Map(report.desks.map((w) => [w.id, w]))
  const alerts = report.alerts
  const rows = alerts.filter((r) => (!status || r.status === status) && (!kind || r.type === kind))
  const count = (s: string) => alerts.filter((r) => r.status === s).length
  const absence = chosen?.action?.command === 'shiftAbsent'
  const label = absence ? '确认缺勤' : '审批异常交班'
  const max = absence ? 120 : 200
  return (
    <>
      <Metrics
        items={[
          ['全部异常与提醒', alerts.length, ClipboardList, ''],
          ['待处理', count('待处理'), AlertTriangle, 'orange'],
          ['提醒', count('提醒'), Clock3, 'blue'],
          ['已处理', count('已处理'), CheckCircle, 'green'],
        ]}
      />
      <section className="panel">
        <div className="wc-bar">
          <h2>异常明细</h2>
          <div className="wc-buttons">
            <div className="wc-toggle">
              {['', '待处理', '提醒', '已处理'].map((s) => (
                <button key={s} onClick={() => filter(s)} aria-pressed={status === s}>
                  {s || '全部'}
                </button>
              ))}
            </div>
            <select aria-label="异常类型" value={kind} onChange={(e) => select(e.target.value)}>
              <option value="">全部类型</option>
              {Array.from(new Set([...alerts.map((r) => r.type), kind].filter(Boolean))).map(
                (k) => (
                  <option key={k}>{k}</option>
                ),
              )}
            </select>
          </div>
        </div>
        {!rows.length ? (
          <Empty text={alerts.length ? '当前筛选下暂无异常' : '所选范围内暂无异常或提醒'} />
        ) : (
          <Table
            key={kind + status}
            columns={['日期 / 班次', '窗口 / 收费员', '异常类型', '情况说明', '状态', '操作']}
            rows={rows.map((r) => {
              const w = desks.get(r.windowId)!
              return {
                id: r.id,
                cells: [
                  <div className="window-cell">
                    {r.day}
                    {r.shift && (
                      <small>
                        {r.shift} · {displayTime(r.startAt!).slice(11, 16)} 至{' '}
                        {r.day === displayTime(r.endAt!).slice(0, 10) ? '' : '次日 '}
                        {displayTime(r.endAt!).slice(11, 16)}
                      </small>
                    )}
                  </div>,
                  <div className="window-cell">
                    {deskName(w)}
                    <small>
                      {w.department}
                      {r.cashier ? ' · ' + r.cashier : ''}
                    </small>
                  </div>,
                  <b>{r.type}</b>,
                  <div className="wo-detail">{r.detail}</div>,
                  <Badge value={r.status} />,
                  <div className="wc-buttons">
                    {r.action && (
                      <button className="link" onClick={() => choose(r)}>
                        {r.action.command === 'shiftAbsent' ? '确认缺勤' : '审批异常交班'}
                      </button>
                    )}
                    {allowed(r.target) && (
                      <button
                        className="link"
                        onClick={() =>
                          go(
                            r.target === '收费窗口排班'
                              ? r.target + '/' + w.id + '/' + r.day
                              : r.target + '/' + (r.reviewDay ?? r.day),
                          )
                        }
                      >
                        {r.target}
                      </button>
                    )}
                  </div>,
                ],
              }
            })}
          />
        )}
      </section>
      {chosen?.action && (
        <Editor
          title={label}
          close={() => choose(undefined)}
          button={label}
          description={[
            chosen.day,
            desks.get(chosen.windowId)?.name,
            chosen.cashier,
            chosen.shift,
            chosen.detail,
            absence ? '' : '审批后关闭交接记录，原班结金额保持不变。',
          ]
            .filter(Boolean)
            .join(' · ')}
          fields={[
            {
              name: '处理意见',
              type: 'textarea',
              placeholder: '请填写核实情况，最多 ' + max + ' 字',
            },
          ]}
          submit={async (f) => {
            const reason = f.处理意见?.trim()
            if (!reason || reason.length > max) return '请填写 1 至 ' + max + ' 字的处理意见'
            const { command, ...ref } = chosen.action!
            await save(path + command, 'POST', { ...ref, reason }, label + '成功')
          }}
        />
      )}
    </>
  )
}

export default function WindowOperations() {
  const { data, page, allowed, go } = useHospital()
  const monitor = page === '窗口异常监管',
    other = monitor ? '窗口运营统计' : '窗口异常监管'
  const [today, setToday] = useState(data.businessDay)
  const range = (n: number) => ({ from: shiftDay(today, 1 - n), to: today })
  const defaults = { ...range(7), departmentId: '', windowId: '', actor: '' }
  const [draft, set] = useState(defaults),
    [query, apply] = useState(defaults),
    [revision, refresh] = useState(0)
  const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v))
  const url = '/outpatient/window-' + (monitor ? 'alerts' : 'statistics') + '?' + params
  const { value, error } = useQuery<Summary | Monitor>(url, revision, monitor ? 30000 : 0)
  // 以服务器的上海营业日为准。跨午夜只滚动快捷日期，保留手动指定的历史区间。
  const serverDay = value && dayOf(value.now)
  const [preset, setPreset] = useState(7)
  useEffect(() => {
    if (!serverDay || serverDay === today) return
    setToday(serverDay)
    if (!preset) return
    const updated = { from: shiftDay(serverDay, 1 - preset), to: serverDay }
    apply((q) => ({ ...q, ...updated }))
    set((d) => (d.from === query.from && d.to === query.to ? { ...d, ...updated } : d))
  }, [serverDay, today, preset, query.from, query.to])
  const desks = value?.desks ?? []
  const departments = new Map(desks.map((w) => [w.departmentId, w.department]))
  const invalid =
    !draft.from ||
    !draft.to ||
    draft.from > draft.to ||
    Date.parse(draft.to) - Date.parse(draft.from) > 30 * 86400000
  function run(filters: typeof draft, days = 0) {
    setPreset(days)
    set(filters)
    apply(filters)
    refresh((r) => r + 1)
  }
  return (
    <>
      <Title
        action={
          allowed(other) && (
            <button className="secondary" onClick={() => go(other)}>
              {other}
            </button>
          )
        }
      >
        {page}
      </Title>
      <div className="wo-page">
        <section className="panel">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!invalid)
                run(
                  { ...draft, actor: draft.actor.trim() },
                  draft.from === query.from && draft.to === query.to ? preset : 0,
                )
            }}
          >
            <div className="filters">
              <div className="wc-toggle">
                {[1, 7, 30].map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-pressed={draft.from === range(n).from && draft.to === today}
                    onClick={() => run({ ...draft, ...range(n), actor: draft.actor.trim() }, n)}
                  >
                    {n === 1 ? '今天' : '近 ' + n + ' 天'}
                  </button>
                ))}
              </div>
              <input
                type="date"
                aria-label="开始日期"
                value={draft.from}
                onChange={(e) => set({ ...draft, from: e.target.value })}
              />
              至
              <input
                type="date"
                aria-label="结束日期"
                value={draft.to}
                onChange={(e) => set({ ...draft, to: e.target.value })}
              />
              <select
                aria-label="窗口所属科室"
                value={draft.departmentId}
                onChange={(e) => set({ ...draft, departmentId: e.target.value, windowId: '' })}
              >
                <option value="">全部科室</option>
                {[...departments].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              <select
                aria-label="收费窗口"
                value={draft.windowId}
                onChange={(e) => set({ ...draft, windowId: e.target.value })}
              >
                <option value="">全部窗口</option>
                {desks
                  .filter((w) => !draft.departmentId || w.departmentId === draft.departmentId)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {deskName(w)}
                    </option>
                  ))}
              </select>
              <input
                aria-label="收费员工号"
                placeholder="收费员工号"
                maxLength={40}
                value={draft.actor}
                onChange={(e) => set({ ...draft, actor: e.target.value })}
              />
              <button className="primary" disabled={invalid}>
                <RefreshCw />
                查询
              </button>
              <button type="button" className="secondary" onClick={() => run(defaults, 7)}>
                重置
              </button>
            </div>
          </form>
          {invalid && <p role="alert">请选择连续 1 至 31 天，结束日期不能早于开始日期。</p>}
          {value && (
            <p className="summary">
              {query.from} 至 {query.to} ·{' '}
              {desks.find((w) => w.id === query.windowId)?.name ??
                departments.get(query.departmentId) ??
                '全部窗口'}
              {query.actor ? ' · 工号 ' + query.actor : ''} · 更新于 {displayTime(value.now)}
              {monitor ? '，每 30 秒刷新。' : '。'}
              <br />
              {monitor
                ? '日结按营业日核查，班次按开班日查询。包含今天时，另查此前未签退班次和营业中的主岗空缺。指定工号时不检查窗口空岗。'
                : '按窗口所属科室统计，收退款按营业日入账，不含线上自助支付。班次和班结按开班日归集，包含已发布的未来班次。'}
            </p>
          )}
        </section>
        {!value ? (
          <Empty text={error || '正在读取窗口数据…'} />
        ) : 'alerts' in value ? (
          <Alerts report={value} />
        ) : (
          <Overview report={value} />
        )}
      </div>
    </>
  )
}
