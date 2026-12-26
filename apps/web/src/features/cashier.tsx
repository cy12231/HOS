import { useEffect, useRef, useState } from 'react'
import { DutyBar, useWindowDuty } from './window-attendance'
import { useHospital } from './model'
import { useQuery, useSubmission } from './api'
import { Modal, Table, Title, Badge } from './ui'
import {
  Booking,
  Orders,
  Registrations,
  Stats,
  Tabs,
  Trend,
  Vouchers,
  channels,
  when,
  money,
  shiftText,
  type ReceiptShift,
  type Act,
  type Flow,
  type Reg,
  type Slot,
  type ClinicDoctor,
  type Receipt,
  type Bill,
  type Person,
} from './portal'
type Window = {
  scheduleEnabled: boolean
  id: string
  name: string
  code: string | null
  location: string
  serviceType: string
  serviceHours: string
}
type Result = {
  patient?: Person & { birthYear: string | null }
  doctors?: ClinicDoctor[]
  slots?: Slot[]
  registrations?: Reg[]
  hold: number
  bills?: Bill[]
  total?: number
  page?: number
  payments?: Receipt[]
  message?: string
  code?: string
  proof?: string
  similar?: boolean
  ticket?: string
  today: string
  shiftTotals?: { paid: number; refunded: number } | null
  pending?: {
    name: string
    number: string
    dept: string
    ref: string
    item: string
    amount: number
  }[]
  refunds?: {
    requestShift?: ReceiptShift
    reviewShift?: ReceiptShift
    id: string
    number: string
    amount: number
    actor: string
    status: string
    time: string
    reason: string
    items: string
  }[]
  closings?: {
    id: string
    time: string
    day: string
    net: number
    windowName: string
    snapshot?: { cash: number; events: Flow[] } | null
  }[]
  stamps?: Record<string, string>
}
const patientTabs = ['患者查档', '新增患者', '账号激活']
export function cashierMenus(permissions: string[]) {
  const list = [
    '收费工作台',
    '患者管理',
    '挂号管理',
    '门诊收费',
    '收费记录',
    '退费管理',
    '票据管理',
    '日结对账',
  ]
  return list.filter((n) =>
    n === '患者管理'
      ? patientTabs.some((p) => permissions.includes(p))
      : n === '退费管理'
        ? permissions.some((p) => p.startsWith('退费'))
        : permissions.includes(n),
  )
}
const sum = (list: Flow[], type = '收费') =>
  list.reduce((n, x) => n + (x.kind === type ? x.amount : 0), 0)
const net = (list: Flow[]) => sum(list) - sum(list, '退款')
function Dashboard({ r, find }: { r: Result; find?: (n: string) => void }) {
  const days = Array.from({ length: 7 }, (_, i) =>
    new Date(Date.parse(r.today) + (i - 6) * 86400000).toISOString().slice(0, 10),
  )
  const events = r.payments ?? [],
    today = events.filter((p) => p.day === r.today),
    income = sum(today)
  const colors = ['#00a792', '#459be6', '#f1ae40', '#8b74dd']
  let percent = 0
  const data = channels.map((c, i) => {
    const total = sum(today.filter((x) => x.channel === c)),
      start = percent
    percent += income ? (100 * total) / income : 0
    return { channel: c, total, segment: colors[i] + ' ' + start + '% ' + percent + '%' }
  })
  return (
    <>
      {r.shiftTotals && (
        <div className="summary filters">
          <strong>本班小计</strong>
          <span>收费 {money(r.shiftTotals.paid)}</span>
          <span>退费 {money(r.shiftTotals.refunded)}</span>
          <strong>净额 {money(r.shiftTotals.paid - r.shiftTotals.refunded)}</strong>
          <small>按本人当班流水统计，含跨日部分</small>
        </div>
      )}
      <Stats
        staff
        items={[
          ['今日收费金额', money(income)],
          ['今日收费笔数', today.filter((x) => x.kind === '收费').length + ' 笔'],
          ['今日退费金额', money(sum(today, '退款'))],
          ['待收费订单', (r.pending?.length ?? 0) + ' 笔'],
        ]}
      />
      <div className="portal-columns">
        <section className="panel">
          <h2>近七日收费趋势（元）</h2>
          <Trend
            labels={days.map((d) => d.slice(5))}
            series={['收费', '退款'].map((name) => ({
              name,
              values: days.map(
                (day) =>
                  sum(
                    events.filter((x) => x.day === day),
                    name,
                  ) / 100,
              ),
            }))}
          />
        </section>
        <section className="panel">
          <h2>今日支付方式占比</h2>
          <div
            className="portal-ring"
            style={{
              background: income
                ? 'conic-gradient(' + data.map((x) => x.segment).join(',') + ')'
                : '#edf2f6',
            }}
          />
          {data.map((x, i) => (
            <div className="row between" key={x.channel}>
              <span>
                <b style={{ color: colors[i] }}>●</b> {x.channel}
              </span>
              {money(x.total)} · {income ? ((x.total / income) * 100).toFixed(1) : 0}%
            </div>
          ))}
        </section>
      </div>
      <section className="panel">
        <h2>本人已认领的待收费订单</h2>
        <Table
          columns={['患者', '挂号 / 就诊号', '科室', '费用项目', '应收金额', '操作']}
          rows={(r.pending ?? []).map((p, i) => ({
            id: String(i),
            cells: [
              p.name,
              p.ref,
              p.dept,
              p.item,
              money(p.amount),
              find && (
                <button className="link" onClick={() => find(p.number)}>
                  去收费
                </button>
              ),
            ],
          }))}
        />
      </section>
    </>
  )
}
function Reconcile({ r, act, windowName }: { r: Result; act: Act; windowName: string }) {
  const { user } = useHospital()
  const [day, pick] = useState(r.today),
    [cash, enter] = useState(''),
    [preview, show] = useState(false)
  const done = r.closings?.find((x) => x.day === day)
  const list = done?.snapshot?.events ?? (r.payments ?? []).filter((x) => x.day === day),
    expected = net(list.filter((x) => x.channel === '现金')),
    actual = Math.round(Number(cash) * 100)
  return (
    <section className="panel">
      <div className="filters">
        <input
          type="date"
          max={r.today}
          value={day}
          onChange={(e) => {
            pick(e.target.value)
            show(false)
            enter('')
          }}
        />
        <button className="secondary" onClick={() => show(true)}>
          生成日结预览
        </button>
      </div>
      <section className="portal-print">
        <h2>
          {day} · {done?.windowName ?? windowName} · {user.name} · {done ? '已日结' : '待核对'}
        </h2>
        <p>模拟日结单，仅供测试 {list.length} 笔流水</p>
        <Table
          limit={5}
          columns={['渠道', '收费', '退款', '净收入']}
          rows={[...channels, '合计'].map((c) => {
            const rows = list.filter((p) => c === '合计' || p.channel === c)
            return {
              id: c,
              cells: [c, money(sum(rows)), money(sum(rows, '退款')), money(net(rows))],
            }
          })}
        />
        {done && (
          <p>
            日结编号 {done.id} · {when(done.time)}{' '}
            {done.snapshot && ' · 实点现金 ' + money(done.snapshot.cash)}
          </p>
        )}
      </section>
      {done ? (
        <button className="link" onClick={() => window.print()}>
          打印日结单
        </button>
      ) : (
        preview && (
          <div className="filters">
            <input
              placeholder="实点现金（元）"
              type="number"
              step="0.01"
              value={cash}
              onChange={(e) => enter(e.target.value)}
            />
            <span>差额 {money(actual - expected)}</span>
            <button
              className="primary"
              disabled={!cash || actual !== expected || !list.length}
              onClick={() => {
                if (confirm('确认渠道金额无误并锁定本人当天账期？'))
                  void act('close', { day, cash: actual, stamp: r.stamps?.[day] }, '日结成功')
              }}
            >
              确认日结
            </button>
          </div>
        )
      )}
      <h2>历史日结单</h2>
      <Table
        columns={['营业日', '实收金额', '确认时间', '操作']}
        rows={(r.closings ?? []).map((x) => ({
          id: x.id,
          cells: [
            x.day,
            money(x.net),
            when(x.time),
            <button className="link" onClick={() => pick(x.day)}>
              查看日结单
            </button>,
          ],
        }))}
      />
    </section>
  )
}
type Access = 'legacy' | 'PRIMARY' | 'REVIEW' | 'offline'
function Desk({ w, access }: { w: Window; access: Access }) {
  const { data, page, user, go, notify } = useHospital()
  const can = (n: string) => data.permissions.includes(n)
  const primary = access === 'legacy' || access === 'PRIMARY'
  const review = (access === 'legacy' || access === 'REVIEW') && can('退费确认')
  const tabs =
    page === '患者管理'
      ? patientTabs.filter(can)
      : page === '退费管理'
        ? [...(primary && can('退费申请') ? ['退费申请'] : []), '待处理退费', '退费记录']
        : []
  const [tab, choose] = useState(tabs[0] ?? ''),
    [query, setQuery] = useState(''),
    [r, put] = useState<Result>(),
    [error, fail] = useState(''),
    [busy, loading] = useState(false),
    [code, setCode] = useState(''),
    [checked, verify] = useState<Result>(),
    [formKey, reset] = useState(0)
  const [view, display] = useState('办理挂号')
  const filters = useRef<Record<string, string>>({ page: '1' })
  const generation = useRef(0)
  const path: Record<string, string> = {
    收费工作台: 'dashboard',
    患者查档: 'lookup',
    挂号管理: 'schedule',
    门诊收费: 'orders',
    收费记录: 'history',
    退费申请: 'eligible',
    待处理退费: 'refunds',
    退费记录: 'refunds',
    票据管理: 'tickets',
    日结对账: 'closing',
  }
  const mode = path[tab || page] ?? '',
    needs = ['lookup', 'schedule', 'orders', 'eligible'].includes(mode)
  const submit = useSubmission()
  const call = (a: string, b: object) =>
    submit<Result>('/cashier/' + a, data, { ...b, windowId: w.id })
  async function read(number = query, documentType = '') {
    const id = ++generation.current
    if (!mode || (needs && !number)) {
      loading(false)
      return
    }
    fail('')
    loading(true)
    try {
      const next = await call(
        mode,
        mode === 'history' || mode === 'tickets'
          ? { ...filters.current, pageSize: String(data.settings.每页条数) }
          : needs
            ? { query: number, ...(documentType ? { documentType } : {}) }
            : {},
      )
      if (id === generation.current) {
        put(next)
        setQuery(next.patient?.number ?? '')
      }
    } catch (e) {
      if (id === generation.current) {
        fail((e as Error).message)
        put(undefined)
      }
    } finally {
      if (id === generation.current) loading(false)
    }
  }
  useEffect(() => {
    const key = 'hos.lookup.' + user.id + '.' + w.id
    const next = sessionStorage.getItem(key) ?? ''
    void read(next)
    if (next) queueMicrotask(() => sessionStorage.removeItem(key))
    return () => {
      generation.current++
    }
    // 每次更换页面、身份或窗口都会重新挂载，输入框仅在查询时提交。
  }, [tab])
  function next(page: string, value: string) {
    sessionStorage.setItem('hos.lookup.' + user.id + '.' + w.id, value)
    go(page)
  }
  const act: Act = async (a, b, message) => {
    if (busy) return false
    const id = ++generation.current
    loading(true)
    fail('')
    try {
      const result = await call(a, { query, ...b })
      if (id !== generation.current) return false
      if (result.code) setCode(result.code)
      else if (a === 'duplicate' || a === 'create') {
        verify(result)
        if (result.patient) {
          put(result)
          setQuery(result.patient.number)
          reset((n) => n + 1)
        }
      } else if (a !== 'print') {
        await read()
        if (a === 'book') display('挂号记录')
      }
      if (message) notify(message + (result.ticket ? ' · ' + result.ticket : ''))
      return true
    } catch (e) {
      fail((e as Error).message)
      return false
    } finally {
      loading(false)
    }
  }
  const p = r?.patient
  return (
    <div className="portal">
      <div className="filters">
        {tabs.length > 0 && (
          <Tabs
            names={tabs}
            value={tab}
            onChange={(n) => {
              if (n === tab || busy) return
              choose(n)
              put(undefined)
              setQuery('')
              verify(undefined)
              fail('')
              setCode('')
            }}
          />
        )}
        {mode && (!needs || query) && (
          <button disabled={busy} className="link" onClick={() => void read()}>
            刷新
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy}>
        {needs && (
          <section className="panel">
            <form
              className="filters"
              onSubmit={(e) => {
                e.preventDefault()
                const b = new FormData(e.currentTarget)
                // 证件只用于本次核验，查到档案后始终用患者号继续办理。
                if (b.get('documentType')) e.currentTarget.reset()
                void read(String(b.get('value')).trim(), String(b.get('documentType') ?? ''))
              }}
            >
              {mode === 'lookup' && (
                <select name="documentType">
                  <option value="">患者号</option>
                  <option>居民身份证</option>
                  <option>护照</option>
                </select>
              )}
              <input
                name="value"
                onChange={() => {
                  if (p) put(undefined)
                }}
                required
                key={query}
                defaultValue={query}
                placeholder={
                  mode === 'orders'
                    ? '患者号、挂号编号或就诊号'
                    : mode === 'lookup'
                      ? '输入完整编号或证件号'
                      : '输入完整患者号'
                }
                autoComplete="off"
              />
              <button className="primary">核验查询</button>
            </form>
            {!p && <p>请输入完整编号，核验患者后办理业务。</p>}
          </section>
        )}
        {tab === '新增患者' && (
          <section className="panel">
            <form
              key={formKey}
              className="portal-form"
              autoComplete="off"
              onChange={(e) => {
                if ((e.target instanceof HTMLSelectElement ? e.target.name : '') !== 'reason') {
                  verify(undefined)
                  put(undefined)
                }
              }}
              onSubmit={(e) => {
                e.preventDefault()
                const b = Object.fromEntries(new FormData(e.currentTarget))
                if (checked?.proof) {
                  if (
                    confirm(
                      '已核对 ' +
                        b.name +
                        ' · ' +
                        b.sex +
                        ' · ' +
                        b.birthDate +
                        ' · 证件尾号 ' +
                        String(b.document).slice(-4) +
                        '，确认建档？',
                    )
                  )
                    void act('create', { ...b, proof: checked.proof })
                } else void act('duplicate', b)
              }}
            >
              <div className="portal-grid">
                <label>
                  姓名
                  <input
                    name="name"
                    required
                    pattern=".*\S.*"
                    title="请填写患者姓名"
                    maxLength={80}
                  />
                </label>
                <label>
                  性别
                  <select required name="sex" defaultValue="">
                    <option value="">请选择</option>
                    <option>男</option>
                    <option>女</option>
                    <option>未知</option>
                  </select>
                </label>
                <label>
                  出生日期
                  <input
                    type="date"
                    required
                    name="birthDate"
                    min="1800-01-01"
                    max={data.businessDay}
                  />
                </label>
                <label>
                  联系电话（选填）
                  <input type="tel" name="phone" />
                </label>
                <label>
                  证件类型
                  <select name="documentType">
                    <option>居民身份证</option>
                    <option>护照</option>
                  </select>
                </label>
                <label>
                  证件号码
                  <input name="document" required maxLength={20} />
                </label>
              </div>
              {checked?.message && <p className="summary">{checked.message}</p>}
              {checked?.similar && (
                <label>
                  重名复核原因
                  <select required name="reason" defaultValue="">
                    <option value="">请核实属于不同人员</option>
                    <option>已核对不同证件</option>
                    <option>已核对原始档案</option>
                  </select>
                </label>
              )}
              <div>
                <button className="primary">{checked?.proof ? '确认建档' : '证件查重'}</button>
              </div>
            </form>
          </section>
        )}
        {tab === '账号激活' && (
          <section className="panel">
            <p className="summary">
              仅限本人自愿申请，当面核对患者号与原件。重新签发会立即作废旧凭证。
            </p>
            <form
              className="portal-form"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault()
                const b = Object.fromEntries(new FormData(e.currentTarget))
                void act('activate', { ...b, verified: true })
                e.currentTarget.reset()
              }}
            >
              <label>
                患者号
                <input name="query" required />
              </label>
              <label>
                本人证件号码
                <input name="document" required />
              </label>
              <label>
                <span>
                  <input type="checkbox" required /> 已现场核验本人证件及申请意愿
                </span>
              </label>
              <div>
                <button className="primary">签发一次性凭证</button>
              </div>
            </form>
          </section>
        )}
        {p && (
          <section className="panel">
            <h2>
              {p.name} {p.number}
            </h2>
            <p>
              {p.sex} · {p.age === null ? '年龄未填' : p.age ? p.age + ' 岁' : '未满一岁'} ·{' '}
              出生年份 {p.birthYear || '未登记'} · 证件 {p.document || '未登记'} · 联系电话{' '}
              {p.phone || '未登记'}
            </p>
            {page === '患者管理' && (
              <div className="filters">
                <button
                  className="link"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(p.number)
                      .then(() => notify('已复制患者号'))
                      .catch(() => notify('请手动复制患者号'))
                  }
                >
                  复制患者号
                </button>
                {can('挂号管理') && (
                  <button className="link" onClick={() => next('挂号管理', p.number)}>
                    继续挂号
                  </button>
                )}
              </div>
            )}
            {mode === 'schedule' && (
              <>
                <Tabs names={['办理挂号', '挂号记录']} value={view} onChange={display} />
                {view === '办理挂号' ? (
                  <Booking
                    patient={p}
                    doctors={r?.doctors ?? []}
                    slots={r?.slots ?? []}
                    act={act}
                    hold={r!.hold}
                  />
                ) : (
                  <Registrations
                    list={r?.registrations ?? []}
                    act={act}
                    pay={can('门诊收费') ? () => next('门诊收费', p.number) : undefined}
                  />
                )}
              </>
            )}
            {mode === 'orders' && (
              <Orders key={p.number} list={r?.bills ?? []} act={act} refresh={() => read()} staff />
            )}
            {mode === 'eligible' && (
              <>
                <p className="summary">
                  仅可办理已退号或已由医护撤销、停止、作废的项目。提交后需由另一位授权收费员复核。
                </p>
                {!r?.bills?.length && <p>暂无可退订单</p>}
                {r?.bills?.map((b) => (
                  <form
                    className="portal-form"
                    key={b.id}
                    onSubmit={(e) => {
                      e.preventDefault()
                      const form = new FormData(e.currentTarget)
                      void act(
                        'refund',
                        {
                          id: b.id,
                          quantities: b.lines.map((_, i) => Number(form.get(String(i)))),
                          reason: form.get('reason'),
                        },
                        '已提交退费复核',
                      )
                    }}
                  >
                    <b>
                      {b.number} · {b.dept} · {money(b.amount)}
                    </b>
                    {b.lines.map((l, i) => (
                      <label key={i}>
                        {l.name} · {money(l.price)} · 可退 {b.remaining[i]} {l.unit}
                        <input
                          name={String(i)}
                          type="number"
                          min={0}
                          max={b.remaining[i]}
                          defaultValue={b.remaining[i]}
                          required
                        />
                      </label>
                    ))}
                    <input name="reason" required maxLength={180} placeholder="退费原因" />
                    <button
                      className="secondary"
                      disabled={b.refunds.some((x) => x.status === '待审核')}
                    >
                      {b.refunds.some((x) => x.status === '待审核')
                        ? '待审核'
                        : b.refunds.some((x) => x.status === '待核验')
                          ? '核验退号并提交复核'
                          : '申请模拟退费'}
                    </button>
                  </form>
                ))}
              </>
            )}
          </section>
        )}
        {mode === 'refunds' && (
          <section className="panel">
            <Table
              columns={[
                '原收费单',
                '退费项目',
                '金额',
                '原因',
                '申请人',
                '申请时间',
                '状态',
                '处理',
              ]}
              rows={(r?.refunds ?? [])
                .filter((x) => (x.status === '待审核') === (tab === '待处理退费'))
                .map((x) => ({
                  id: x.id,
                  cells: [
                    x.number,
                    x.items,
                    money(x.amount),
                    x.reason,
                    <>
                      {x.actor}
                      {x.requestShift && <small>申请 · {shiftText(x.requestShift)}</small>}
                      {x.reviewShift && <small>复核 · {shiftText(x.reviewShift)}</small>}
                    </>,
                    when(x.time),
                    <Badge value={x.status} />,
                    x.status === '待审核' && review && x.actor !== user.id && (
                      <div className="row">
                        {['确认退费', '驳回'].map((n) => (
                          <button
                            className="link"
                            key={n}
                            onClick={() => {
                              if (confirm(n + ' · ' + money(x.amount) + '（模拟原路退回）？'))
                                void act(
                                  'review',
                                  { id: x.id, approve: n === '确认退费' },
                                  '已完成复核',
                                )
                            }}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    ),
                  ],
                }))}
            />
          </section>
        )}
        {r && mode === 'dashboard' && (
          <Dashboard
            r={r}
            find={primary && can('门诊收费') ? (n) => next('门诊收费', n) : undefined}
          />
        )}
        {r && mode === 'closing' && <Reconcile r={r} act={act} windowName={w.name} />}
        {r && ['history', 'tickets'].includes(mode) && (
          <section className="panel">
            <Vouchers
              remote={{
                page: r.page ?? 1,
                total: r.total ?? 0,
                turn: (page) => {
                  filters.current.page = String(page)
                  void read()
                },
                search: (values) => {
                  filters.current = { ...values, page: '1' }
                  void read()
                },
                filters: filters.current,
              }}
              list={r.payments ?? []}
              act={act}
              tickets={mode === 'tickets'}
              canPrint={access !== 'offline'}
              hospital={data.hospital.医院名称}
            />
          </section>
        )}
      </fieldset>
      {code && (
        <Modal title="激活凭证" close={() => setCode('')}>
          <h2>{code}</h2>
          <p>仅展示一次，10 分钟内有效，请当面交给患者本人。</p>
        </Modal>
      )}
    </div>
  )
}
function WindowDesk({ w }: { w: Window }) {
  const { data, page } = useHospital()
  const controlled = w.scheduleEnabled
  const allowed = data.windowPermissions?.includes('上下班签到')
  const duty = useWindowDuty(controlled && allowed ? w.id : undefined)
  const { row } = duty
  const access: Access = !controlled
    ? 'legacy'
    : row?.status === 'IN_PROGRESS' && row.duty === 'ON_DUTY' && row.label === '在岗'
      ? row.position
      : 'offline'
  const blocked =
    ['患者管理', '挂号管理', '门诊收费'].includes(page) &&
    (access === 'offline' || access === 'REVIEW')
  const checking = controlled && allowed && !duty.value && !duty.error
  return (
    <>
      {controlled &&
        (allowed ? (
          <DutyBar {...duty} />
        ) : (
          <p className="summary">当前窗口已启用排班控制，请联系管理员核对上下班签到权限。</p>
        ))}
      {checking ? null : blocked ? (
        <section className="panel">
          <h2>当前无法办理{page}</h2>
          <p className="summary">
            {access === 'REVIEW'
              ? '当前为复核岗，不能办理主岗业务。请进入「退费管理」处理授权范围内的待审核申请。'
              : '请核对窗口、班次并签到或返岗。离岗期间仍可查询本人历史记录和核对日结。'}
          </p>
        </section>
      ) : (
        <>
          {page === '退费管理' && access === 'offline' && (
            <p className="summary">离岗期间仅可查询本人经办的申请和复核记录。</p>
          )}
          {page === '退费管理' && access === 'REVIEW' && !data.permissions.includes('退费确认') && (
            <p className="summary">本班为复核岗，请联系管理员核对退费确认权限。</p>
          )}
          <Desk
            key={[w.id, page, access, row?.id, page === '收费工作台' && duty.value?.today].join(
              ':',
            )}
            w={w}
            access={access}
          />
        </>
      )}
    </>
  )
}
export default function Cashier() {
  const { data, page, user, deptName } = useHospital()
  const { value: windows, error } = useQuery<Window[]>('/cashier/windows', 0, 30000)
  const [chosen, select] = useState('')
  const key = 'hos.window.' + user.id + '.' + user.dept
  useEffect(() => {
    select(sessionStorage.getItem(key) ?? '')
  }, [data, key])
  const w = windows?.find((x) => x.id === chosen) ?? windows?.[0]
  const waiting = !page || !!error || (!!windows && !w)
  // 同时刷新职工权限与窗口列表，保留当前页面，避免重新登录。
  useEffect(() => {
    if (!waiting) return
    const refresh = () => window.dispatchEvent(new Event('hos:refresh'))
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [waiting])
  return (
    <>
      <Title
        action={
          w && (
            <select
              aria-label="收费窗口"
              value={w.id}
              onChange={(e) => {
                select(e.target.value)
                sessionStorage.setItem(key, e.target.value)
              }}
            >
              {windows?.map((x) => (
                <option key={x.id} value={x.id}>
                  {[x.code, x.name, x.location, x.serviceHours].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          )
        }
      >
        {page || '收费服务'}
      </Title>
      {w && page ? (
        <WindowDesk w={w} key={w.id} />
      ) : waiting ? (
        <section className="panel">
          <h2>
            {error
              ? '窗口列表加载失败'
              : !page
                ? '尚未开放收费员功能'
                : '当前科室没有已授权的收费窗口'}
          </h2>
          <p className="summary">
            {error ||
              (!page
                ? '请联系超级管理员，在「角色权限 → 收费员」中勾选所需功能。'
                : '请超级管理员进入「收费窗口」，选择「' +
                  deptName(user.dept) +
                  '」的启用窗口，点击「配置授权」，勾选 ' +
                  user.name +
                  '（工号 ' +
                  user.id +
                  '）并保存。')}
          </p>
          {!!user.otherDepts?.length && page && !error && (
            <p>如果已在其他科室获得授权，可在顶部切换科室。</p>
          )}
          <button
            type="button"
            className="primary"
            onClick={() => window.dispatchEvent(new Event('hos:refresh'))}
          >
            刷新授权
          </button>
        </section>
      ) : (
        <p className="summary">正在加载授权窗口…</p>
      )}
    </>
  )
}
