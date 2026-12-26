import { useState, type ReactNode } from 'react'
import {
  CalendarCheck,
  CreditCard,
  FileCheck2,
  Pill,
  Wallet,
  ReceiptText,
  Undo2,
  ClipboardList,
  type LucideIcon,
} from 'lucide-react'
import { Badge, Modal, Table } from './ui'

export const money = (v: number) => '¥' + (v / 100).toFixed(2)
export const when = (v: string) =>
  new Date(v).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
export const dayOf = (v: string) => new Date(Date.parse(v) + 28800000).toISOString().slice(0, 10)
export const channels = ['微信', '支付宝', '银行卡', '现金']
export type Act = (action: string, body: object, success?: string) => Promise<boolean>
export type Person = {
  name: string
  number: string
  document: string
  phone: string
  sex: string
  age: number | null
  birthDate?: string
}
export type ClinicDoctor = {
  doctorKey: string
  dept: string
  doctor: string
  intro: string
  location: string
}
export type Slot = ClinicDoctor & {
  id: string
  version: number
  day: string
  start: string
  end: string
  room: string
  feeName: string
  fee: number
  remaining: number
}
export type Reg = {
  id: string
  number: string
  status: string
  reason?: string
  slot: Slot
  queueNo?: number
  current?: number
  ahead?: number
  bill: { number: string; status: string }
  expiresAt: string
}
export type Line = { name: string; price: number; quantity: number; unit: string }
export type Bill = {
  id: string
  number: string
  dept: string
  ref: string
  lines: Line[]
  amount: number
  status: string
  claimed: boolean
  refunds: { amount: number; status: string }[]
  remaining: number[]
}
export type Flow = { amount: number; day: string; channel: string; kind: string }
export type ReceiptShift = {
  shiftName: string
  position: 'PRIMARY' | 'REVIEW'
  startAt: string
  endAt: string
}
export const shiftText = (s: ReceiptShift) => {
  const clock = (v: string) => new Date(Date.parse(v) + 28800000).toISOString().slice(11, 16)
  return [
    dayOf(s.startAt),
    s.shiftName,
    s.position === 'PRIMARY' ? '主岗' : '复核岗',
    clock(s.startAt) + '–' + (dayOf(s.startAt) === dayOf(s.endAt) ? '' : '次日 ') + clock(s.endAt),
  ].join(' · ')
}
export type Receipt = Flow & {
  shift?: ReceiptShift
  id: string
  name: string
  patientNo: string
  number: string
  actor: string
  ticket: string
  window: string
  original?: string
  dept: string
  status: string
  time: string
  prints: string[]
  lines: Line[]
}
export type Panel = { title: string; body: ReactNode }
export function Tabs({
  names,
  value,
  onChange,
}: {
  names: string[]
  value: string
  onChange: (n: string) => void
}) {
  return (
    <div className="portal-tabs">
      {names.map((n) => (
        <button key={n} type="button" aria-pressed={n === value} onClick={() => onChange(n)}>
          {n}
        </button>
      ))}
    </div>
  )
}
export function Stats({
  items,
  staff = false,
}: {
  items: [string, string, (() => void)?][]
  staff?: boolean
}) {
  const icons: LucideIcon[] = staff
    ? [Wallet, ReceiptText, Undo2, ClipboardList]
    : [CalendarCheck, CreditCard, FileCheck2, Pill]
  return (
    <section className="metrics">
      {items.map(([title, value, go], i) => {
        const Icon = icons[i]!
        const inner = (
            <>
              <span>
                <Icon />
              </span>
              <div>
                {title}
                <strong>{value}</strong>
              </div>
            </>
          ),
          className = 'panel metric portal-stat ' + ['', 'blue', 'green', 'orange'][i]
        return go ? (
          <button key={title} className={className} onClick={go}>
            {inner}
          </button>
        ) : (
          <div key={title} className={className}>
            {inner}
          </div>
        )
      })}
    </section>
  )
}
export function Trend({
  labels,
  series,
}: {
  labels: string[]
  series: { name: string; values: (number | null)[] }[]
}) {
  const values = series.flatMap((s) => s.values).filter((v): v is number => v !== null)
  if (!values.length) return <p className="summary">暂无该指标的记录</p>
  const max = Math.max(...values, 1),
    colors = ['#00998c', '#ed952c']
  return (
    <div className="portal-trend">
      <div className="filters">
        {series.map((s, i) => (
          <b key={s.name} style={{ color: colors[i] }}>
            {s.name}
          </b>
        ))}
      </div>
      <svg
        viewBox="0 0 560 194"
        role="img"
        aria-label={series.map((s) => s.name).join('、') + '趋势'}
      >
        {[25, 68, 111, 154].map((y) => (
          <path key={y} d={'M20 ' + y + 'H540'} stroke="#e4edf0" />
        ))}
        {series.map(({ values, name }, i) => {
          const pts = values
            .map((v, j) => ({
              x: labels.length === 1 ? 280 : 32 + (496 * j) / (labels.length - 1),
              y: 154 - ((v ?? 0) * 123) / max,
              v,
              j,
            }))
            .filter((p) => p.v !== null)
          return (
            <g key={name} fill={colors[i]}>
              <polyline
                points={pts.map((p) => p.x + ',' + p.y).join(' ')}
                fill="none"
                stroke={colors[i]}
                strokeWidth="2.5"
              />
              {pts.map((p) => (
                <g key={p.j}>
                  <circle cx={p.x} cy={p.y} r="4">
                    <title>{labels[p.j] + ' · ' + name + ' ' + p.v}</title>
                  </circle>
                  <text x={p.x} y={p.y + (i ? 15 : -9)} textAnchor="middle" fontSize="12">
                    {p.v}
                  </text>
                </g>
              ))}
            </g>
          )
        })}
        {labels.map((d, j) => (
          <text
            key={j}
            x={labels.length === 1 ? 280 : 32 + (496 * j) / (labels.length - 1)}
            y="189"
            fontSize="12"
            fill="#65748a"
            textAnchor="middle"
          >
            {d}
          </text>
        ))}
      </svg>
    </div>
  )
}
export function Booking({
  doctors,
  slots,
  act,
  hold,
  patient,
}: {
  doctors: ClinicDoctor[]
  slots: Slot[]
  act: Act
  hold: number
  patient: Person
}) {
  const [q, setQ] = useState(''),
    [dept, setDept] = useState(''),
    [doctor, setDoctor] = useState(''),
    [day, setDay] = useState('')
  const roster = doctors.filter((d) => !dept || d.dept === dept)
  const matches = roster.filter(
    (d) =>
      (!doctor || d.doctorKey === doctor) &&
      [d.dept, d.doctor, d.intro].some((text) => text.includes(q.trim())),
  )
  const keys = new Set(matches.map((d) => d.doctorKey))
  const rows = slots.filter((s) => keys.has(s.doctorKey) && (!day || s.day === day))
  const listed = new Set(rows.map((s) => s.doctorKey))
  const missing = matches.filter((d) => !listed.has(d.doctorKey))
  const nearest = new Map<string, Slot>()
  for (const slot of slots) {
    if (slot.remaining > 0 && !nearest.has(slot.doctorKey)) nearest.set(slot.doctorKey, slot)
  }
  function reset() {
    setQ('')
    setDept('')
    setDoctor('')
    setDay('')
  }
  return (
    <>
      <div className="filters">
        <input placeholder="搜索科室或医生" value={q} onChange={(e) => setQ(e.target.value)} />
        <select
          aria-label="选择科室"
          value={dept}
          onChange={(e) => {
            setDept(e.target.value)
            setDoctor('')
          }}
        >
          <option value="">全部科室</option>
          {Array.from(new Set(doctors.map((s) => s.dept))).map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <select aria-label="选择医生" value={doctor} onChange={(e) => setDoctor(e.target.value)}>
          <option value="">全部医生</option>
          {roster.map((d) => (
            <option key={d.doctorKey} value={d.doctorKey}>
              {d.doctor}
              {!dept && ' · ' + d.dept}
            </option>
          ))}
        </select>
        <input
          aria-label="就诊日期"
          type="date"
          value={day}
          onChange={(e) => setDay(e.target.value)}
          min={dayOf(new Date().toISOString())}
        />
        <button type="button" className="secondary" onClick={reset}>
          重置
        </button>
      </div>
      {!matches.length ? (
        <p className="summary">
          {!doctors.length
            ? '暂无门诊医生，请联系医院咨询。'
            : '没有匹配的医生，请更换关键词或重置筛选条件。'}
        </p>
      ) : rows.length > 0 ? (
        <p className="summary">挂号后请在 {hold} 分钟内完成模拟缴费，最迟不超过出诊结束时间。</p>
      ) : (
        <p className="summary">
          {day ? (
            <>
              所选日期没有可预约的出诊时段。{' '}
              <button className="link" onClick={() => setDay('')}>
                查看全部日期
              </button>
            </>
          ) : (
            '当前医生暂无已发布的出诊时段，请稍后刷新或联系医院咨询放号时间。'
          )}
        </p>
      )}
      {rows.length > 0 && (
        <Table
          key={q + dept + doctor + day}
          columns={['科室 / 地点', '出诊医生', '日期 / 时段', '诊室', '余号', '挂号费', '操作']}
          rows={rows.map((s) => ({
            id: s.id,
            cells: [
              <>
                {s.dept}
                <small>{s.location}</small>
              </>,
              <>
                {s.doctor}
                <small>{s.intro}</small>
              </>,
              <>
                {s.day}
                <small>
                  {s.start} – {s.end}
                </small>
              </>,
              s.room,
              s.remaining,
              <>
                {money(s.fee)}
                <small>{s.feeName}</small>
              </>,
              <button
                className="link"
                disabled={!s.remaining}
                onClick={() => {
                  if (
                    confirm(
                      [
                        patient.name + ' · ' + patient.number,
                        s.dept + ' · ' + s.doctor + ' · ' + s.room,
                        s.day + ' ' + s.start + ' – ' + s.end,
                        '挂号费 ' + money(s.fee) + '，确认挂号？',
                      ].join('\n'),
                    )
                  )
                    void act('book', { id: s.id, version: s.version }, '挂号成功')
                }}
              >
                {s.remaining ? '确认挂号' : '已约满'}
              </button>,
            ],
          }))}
        />
      )}
      {missing.length > 0 && (
        <>
          {rows.length > 0 && <h3>其他医生</h3>}
          <Table
            key={'doctors' + q + dept + doctor + day}
            columns={['科室 / 地点', '医生 / 简介', '挂号情况']}
            rows={missing.map((d) => {
              const next = nearest.get(d.doctorKey)
              return {
                id: d.doctorKey,
                cells: [
                  <>
                    {d.dept}
                    <small>{d.location}</small>
                  </>,
                  <>
                    {d.doctor}
                    <small>{d.intro}</small>
                  </>,
                  next ? (
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setDoctor(d.doctorKey)
                        setDay(next.day)
                      }}
                    >
                      查看可约日期 · {next.day}
                    </button>
                  ) : (
                    <Badge value={day ? '当日暂无号源' : '暂未放号'} />
                  ),
                ],
              }
            })}
          />
        </>
      )}
    </>
  )
}
export const upcomingTab = '待就诊（含候诊）'
export const isUpcoming = (r: Reg) => r.status === '待就诊' || r.status === '候诊中'

export function Registrations({
  initialTab,
  list,
  act,
  pay,
}: {
  initialTab?: string
  list: Reg[]
  act: Act
  pay?: (number: string) => void
}) {
  const [tab, setTab] = useState(initialTab || '全部挂号')
  const rows = list
    .filter((r) => tab === '全部挂号' || (tab === upcomingTab ? isUpcoming(r) : r.status === tab))
    .sort((a, b) => Number(b.status === '待缴费') - Number(a.status === '待缴费'))
  return (
    <>
      <Tabs
        names={[
          '全部挂号',
          '待缴费',
          pay ? upcomingTab : '待就诊',
          '候诊中',
          '接诊中',
          '已完成',
          '已取消',
        ]}
        value={tab}
        onChange={setTab}
      />
      <Table
        key={tab}
        columns={['挂号编号', '科室 / 医生', '时间 / 地点', '费用', '状态', '操作']}
        rows={rows.map((r) => ({
          id: r.id,
          cells: [
            r.number,
            <>
              {r.slot.dept}
              <small>{r.slot.doctor}</small>
            </>,
            <>
              {r.slot.day} {r.slot.start} – {r.slot.end}
              <small>
                {r.slot.location} · {r.slot.room}
              </small>
            </>,
            <>
              {money(r.slot.fee)}
              <small>{r.bill.status}</small>
            </>,
            <>
              <Badge value={r.status} />
              <small>
                {r.reason ?? (r.status === '待缴费' ? '支付截止 ' + when(r.expiresAt) : '')}
              </small>
            </>,
            <div className="row">
              {r.status === '待缴费' && pay && (
                <button className="link" onClick={() => pay(r.bill.number)}>
                  去缴费
                </button>
              )}
              {r.status === '待就诊' && (
                <button
                  className="link"
                  onClick={() => {
                    if (confirm('已到院，确认报到？'))
                      void act('checkin', { id: r.id }, '已报到，请留意叫号')
                  }}
                >
                  到院报到
                </button>
              )}
              {['待缴费', '待就诊'].includes(r.status) && (
                <button
                  className="link danger"
                  onClick={() => {
                    if (confirm('确认取消该挂号？已付费用进入退费核验。'))
                      void act('cancel', { id: r.id }, '已取消挂号')
                  }}
                >
                  取消挂号
                </button>
              )}
              {r.status === '候诊中' && (
                <button
                  className="link"
                  onClick={() =>
                    alert(
                      '我的号码 ' +
                        r.queueNo +
                        ' · 当前叫号 ' +
                        (r.current ?? '暂无') +
                        '\n前方等待 ' +
                        r.ahead +
                        ' 人 · 暂无法估算等待时间\n诊室 ' +
                        r.slot.room +
                        ' · 请刷新查看最新进度',
                    )
                  }
                >
                  查看排队 · {r.queueNo}号
                </button>
              )}
            </div>,
          ],
        }))}
      />
    </>
  )
}
export function Details({ lines }: { lines: Line[] }) {
  return (
    <>
      {lines.map((l, i) => (
        <p className="row between" key={i}>
          <span>
            {l.name} · {money(l.price)} × {l.quantity}
            {l.unit}
          </span>
          <b>{money(l.price * l.quantity)}</b>
        </p>
      ))}
    </>
  )
}
export function Orders({
  refresh,
  list,
  act,
  staff = false,
  focus,
}: {
  list: Bill[]
  refresh: () => Promise<void>
  act: Act
  staff?: boolean
  focus?: string
}) {
  const [id, select] = useState(''),
    [channel, choose] = useState(staff ? '现金' : '微信')
  const [paying, setPaying] = useState(false)
  // 保留本次付款使用的账单快照，刷新成功取得新账单后才能再次提交。
  const [submitted, setSubmitted] = useState<Bill>()
  const bill = list.find((b) => b.id === id) || list.find((b) => b.number === focus) || list[0]
  if (!bill) return <p className="summary">暂无待缴费用</p>
  return (
    <div className="portal-columns order-list">
      <div>
        {list.map((b) => (
          <button
            className={'portal-item ' + (b === bill ? 'picked' : '')}
            key={b.id}
            onClick={() => select(b.id)}
          >
            {b.dept} · {money(b.amount)} {b.claimed ? '已认领' : ''}
            <small>
              {b.number} · {b.ref}
            </small>
          </button>
        ))}
      </div>
      <div>
        <h2>费用明细</h2>
        <Details lines={bill.lines} />
        <h2>应收合计 {money(bill.amount)}</h2>
        <p className="summary">模拟支付，仅供测试，不发生真实扣款。</p>
        {paying ? (
          <p role="status">正在核对付款结果…</p>
        ) : submitted && list.includes(submitted) ? (
          <div className="filters">
            <p role="status">请先核对原订单，避免重复付款。</p>
            <button className="secondary" onClick={() => void refresh()}>
              刷新待缴订单
            </button>
          </div>
        ) : staff && !bill.claimed ? (
          <button
            className="primary"
            onClick={() => void act('claim', { id: bill.id }, '已认领，15 分钟内有效')}
          >
            认领订单
          </button>
        ) : (
          <div className="filters">
            <select value={channel} onChange={(e) => choose(e.target.value)}>
              {channels
                .filter((c) => staff || c !== '现金')
                .map((c) => (
                  <option key={c}>{c}</option>
                ))}
            </select>
            <button
              className="primary"
              onClick={() => {
                if (
                  confirm(
                    bill.number +
                      ' · ' +
                      channel +
                      ' · ' +
                      money(bill.amount) +
                      '\n确认模拟' +
                      (staff ? '收款' : '缴费') +
                      '？',
                  )
                ) {
                  setSubmitted(bill)
                  setPaying(true)
                  void act(
                    'pay',
                    { id: bill.id, channel, amount: bill.amount },
                    '模拟支付成功，已生成票据',
                  ).finally(() => setPaying(false))
                }
              }}
            >
              {staff ? '确认模拟收款' : '确认模拟缴费'}
            </button>
            {staff && (
              <button
                className="link"
                onClick={() => void act('release', { id: bill.id }, '已释放')}
              >
                释放订单
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
export function Vouchers({
  remote,
  list,
  act,
  tickets = false,
  canPrint = true,
  hospital,
}: {
  remote?: {
    page: number
    total: number
    turn: (page: number) => void
    search: (values: Record<string, string>) => void
    filters: Record<string, string>
  }
  list: Receipt[]
  act: Act
  tickets?: boolean
  canPrint?: boolean
  hospital: string
}) {
  const [q, search] = useState(remote?.filters.keyword ?? ''),
    [day, date] = useState(remote?.filters.day ?? ''),
    [channel, choose] = useState(remote?.filters.channel ?? ''),
    [status, filter] = useState(remote?.filters.status ?? ''),
    [id, select] = useState('')
  const [printed, remember] = useState<Record<string, string[]>>({})
  const keyword = q.trim().toUpperCase()
  const p = list.find((x) => x.id === id)
  const prints = p ? [...p.prints, ...(printed[p.id] ?? [])] : []
  return (
    <>
      <div className="filters">
        <input
          placeholder="收费单号、票号或患者号"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <input type="date" value={day} onChange={(e) => date(e.target.value)} />
        <select value={channel} onChange={(e) => choose(e.target.value)}>
          <option value="">全部渠道</option>
          {channels.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={status} onChange={(e) => filter(e.target.value)}>
          <option value="">全部状态</option>
          {['有效', '部分退费', '已全退', '已退款'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        {remote && (
          <button
            className="primary"
            type="button"
            onClick={() => remote.search({ keyword: q, day, channel, status })}
          >
            查询
          </button>
        )}
      </div>
      <Table
        remote={remote}
        key={q + channel + day + status}
        columns={[
          tickets ? '票号' : '收费单号',
          '患者',
          '科室',
          '类型 / 渠道',
          '金额',
          '时间 / 经办',
          '状态',
          '操作',
        ]}
        rows={list
          .filter(
            (x) =>
              !!remote ||
              ([x.number, x.ticket, x.patientNo].some((code) =>
                code.toUpperCase().includes(keyword),
              ) &&
                (!day || x.day === day) &&
                (!channel || x.channel === channel) &&
                (!status || x.status === status)),
          )
          .map((x) => ({
            id: x.id,
            cells: [
              tickets ? x.ticket : x.number,
              <>
                {x.name}
                <small>{x.patientNo}</small>
              </>,
              x.dept,
              x.kind + ' · ' + x.channel,
              money(x.amount),
              <>
                {when(x.time)}
                <small>{x.actor}</small>
                {x.shift && <small>{shiftText(x.shift)}</small>}
              </>,
              <Badge value={x.status} />,
              <button className="link" onClick={() => select(x.id)}>
                {tickets ? '预览票据' : '查看明细'}
              </button>,
            ],
          }))}
      />
      {p && (
        <Modal title={p.kind + '明细'} close={() => select('')}>
          <section className="portal-print">
            <h2>
              {hospital} · {p.kind}凭证
            </h2>
            <p>模拟凭证，仅供测试 {prints.length ? ' · 补打' : ''}</p>
            <p>
              {p.ticket} · {p.status}
            </p>
            {p.original && <p>原票号 {p.original}</p>}
            <p>
              {p.number} · {p.name} · {p.patientNo}
            </p>
            <Details lines={p.lines} />
            <strong>
              {money(p.amount)} · {p.channel}
            </strong>
            <p>
              {when(p.time)} · {p.window}
            </p>
          </section>
          {p.shift && <p>经办班次 · {shiftText(p.shift)}</p>}
          {tickets && (
            <>
              <p>打印记录 {prints.map(when).join('、') || '尚未打印'}</p>
              <footer>
                <button
                  className="primary"
                  disabled={!canPrint}
                  onClick={async () => {
                    if (await act('print', { id: p.id })) {
                      window.print()
                      remember((old) => ({
                        ...old,
                        [p.id]: [...(old[p.id] ?? []), new Date().toISOString()],
                      }))
                    }
                  }}
                >
                  {canPrint ? (prints.length ? '补打' : '打印') + '模拟凭证' : '在岗后可打印'}
                </button>
              </footer>
            </>
          )}
        </Modal>
      )}
    </>
  )
}
