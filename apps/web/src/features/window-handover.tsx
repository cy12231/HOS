import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useHospital } from './model'
import { useQuery } from './api'
import { useClinicalWrite, displayTime } from './clinical-form'
import { Title, Table, Modal, Badge, Empty } from './ui'
import { money, shiftText, type ReceiptShift, type Flow } from './portal'
import { path, type Person } from './window-calendar-form'

const labels = { PENDING: '待接班', CONFIRMED: '已接班', EXCEPTION: '交接异常', CLOSED: '已办结' }
type Status = keyof typeof labels
type Amounts = {
  received: number
  refunded: number
  net: number
  expectedCash: number
  actualCash: number
  difference: number
  id: string
  createdAt: string
}
type Member = { user: Person }
type Shift = ReceiptShift & {
  id: string
  version: number
  member: Member
  window: { name: string; code?: string; department: { name: string } }
  duty: string
  status: string
  closing?: Amounts
  incoming?: { status: Status }
  outgoing?: { status: Status }
}
type Transfer = {
  id: string
  version: number
  status: Status
  from: Shift
  to?: Shift
  notes: string
  exceptionReason?: string
  createdAt: string
  confirmedAt?: string
  reviewer?: Person
  canAccept: boolean
  canReport: boolean
  canResolve: boolean
  receiving: boolean
}
type List<T> = { day: string; today: string; rows: T[] }
type Statement = Amounts & {
  stamp?: string
  claims?: number
  candidates?: { id: string; shiftName: string; member: Member; startAt: string; endAt: string }[]
  snapshot: { pendingRefunds: number; events: (Flow & { ticket: string })[] }
}
const who = (person: Person) => person.name + '（' + person.login + '）'
const windowName = (s: Shift) => s.window.department.name + ' · ' + s.window.name
const name = (s: Shift) => who(s.member.user)
const next = (s: Shift) =>
  s.outgoing ? labels[s.outgoing.status] : s.status === 'COMPLETED' ? '未生成班结单' : '待班结'
const transferStatus = (h: Transfer) =>
  h.status === 'CLOSED' ? (h.reviewer ? '异常已处理' : '独立班结') : labels[h.status]

function Totals({ value }: { value: Amounts }) {
  return (
    <div className="shift-amounts">
      <span>
        收费 <b>{money(value.received)}</b>
      </span>
      <span>
        退费 <b>{money(value.refunded)}</b>
      </span>
      <span>
        净额 <b>{money(value.net)}</b>
      </span>
      <span>
        应交现金 <b>{money(value.expectedCash)}</b>
      </span>
      {value.id && (
        <>
          <span>
            实点净额 <b>{money(value.actualCash)}</b>
          </span>
          <span>
            现金差额{' '}
            <b className={value.difference ? 'shift-error' : ''}>{money(value.difference)}</b>
          </span>
        </>
      )}
    </div>
  )
}

function StatementDialog({ s, close }: { s: Shift; close: () => void }) {
  const { allowed, go } = useHospital()
  const { value: v, error } = useQuery<Statement>(
    '/outpatient/window-closing?id=' + s.id + '&version=' + s.version,
  )
  const save = useClinicalWrite()
  const [input, enter] = useState(''),
    [busy, setBusy] = useState(false),
    [message, fail] = useState('')
  const options = v?.candidates ?? []
  const cash = /^-?\d+(\.\d{1,2})?$/.test(input) ? Math.round(Number(input) * 100) : NaN
  const difference = v ? cash - v.expectedCash : NaN
  const mismatch = Number.isFinite(difference) && difference !== 0
  const blocked = !allowed('上下班签到') || (options.length > 0 && !allowed('交接班管理'))
  return (
    <Modal
      title={s.closing ? '班结单' : '核对班结'}
      close={() => {
        if (!busy) close()
      }}
    >
      {error && <p role="alert">{error}</p>}
      {!error && !v && <p>正在核对本班流水…</p>}
      {v && (
        <>
          <section className="portal-print">
            <p>
              {windowName(s)} · {name(s)}
            </p>
            <small>{shiftText(s)}</small>
            <Totals value={v} />
            {v.createdAt && <p>班结时间 · {displayTime(v.createdAt)}</p>}
            <h3>营业日及渠道明细</h3>
            {v.snapshot.events?.length ? (
              <div className="shift-lines">
                {Array.from(new Set(v.snapshot.events.map((x) => x.day + ' · ' + x.channel)))
                  .sort()
                  .map((k) => {
                    const list = v.snapshot.events.filter((x) => x.day + ' · ' + x.channel === k)
                    const sum = (kind: string) =>
                      money(list.reduce((n, x) => (x.kind === kind ? n + x.amount : n), 0))
                    return (
                      <div key={k}>
                        <b>
                          {k}（{list.length} 笔）
                        </b>
                        <span>
                          收 {sum('收费')} · 退 {sum('退款')}
                        </span>
                      </div>
                    )
                  })}
              </div>
            ) : (
              <p>本班暂无收费及退费流水。</p>
            )}
            {!!v.snapshot.pendingRefunds && (
              <p className="summary">
                交班时有 {v.snapshot.pendingRefunds} 笔待审核退费，未计入退款。
              </p>
            )}
          </section>
          {v.snapshot.events?.length > 0 && (
            <details>
              <summary>逐笔核对（{v.snapshot.events.length} 笔）</summary>
              <div className="shift-lines">
                {v.snapshot.events.map((x) => (
                  <div key={x.ticket}>
                    <small>
                      {x.day} · {x.ticket}
                    </small>
                    <span>
                      {x.channel} · {x.kind} {money(x.amount)}
                    </span>
                  </div>
                ))}
              </div>
            </details>
          )}
          {v.id ? (
            <footer>
              <button className="secondary" onClick={() => window.print()}>
                打印班结单
              </button>
            </footer>
          ) : v.claims ? (
            <p role="alert">
              请先收款或释放 {v.claims} 笔已认领订单。
              <button className="link" onClick={() => go('上下班签到')}>
                查看班次
              </button>
            </p>
          ) : blocked ? (
            <p role="alert">请联系管理员核对签到和交接班权限。</p>
          ) : (
            <form
              className="shift-form"
              onSubmit={async (e) => {
                e.preventDefault()
                if (busy) return
                if (!Number.isSafeInteger(cash)) return fail('请输入金额，最多两位小数')
                const form = new FormData(e.currentTarget)
                if (!confirm('确认提交班结？本班将停止办理收费业务，班结单提交后不能修改。')) return
                setBusy(true)
                fail('')
                try {
                  await save(
                    path + 'shiftSettle',
                    'POST',
                    {
                      id: s.id,
                      expectedVersion: s.version,
                      stamp: v.stamp,
                      cash,
                      toId: form.get('target') || null,
                      notes: form.get('notes'),
                      reason: form.get('reason') ?? '',
                    },
                    mismatch
                      ? '差异已登记，等待管理员处理'
                      : options.length
                        ? '已交班，等待接班人确认'
                        : '班结成功，请办理签退',
                  )
                  close()
                } catch (e) {
                  fail((e as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <label>
                实点现金净额（元）
                <input
                  required
                  inputMode="text"
                  value={input}
                  maxLength={14}
                  placeholder="实收减现金退款，可填负数"
                  onChange={(e) => enter(e.target.value)}
                />
              </label>
              {mismatch && (
                <label className="shift-error">
                  差额 {money(difference)}，请填写原因并提交审批
                  <input name="reason" maxLength={200} required />
                </label>
              )}
              {options.length ? (
                <label>
                  接班人
                  <select
                    name="target"
                    required
                    defaultValue={options.length === 1 ? options[0]?.id : ''}
                  >
                    <option value="">请选择接班人</option>
                    {options.map((x) => (
                      <option key={x.id} value={x.id}>
                        {who(x.member.user)} · {x.shiftName} · {displayTime(x.startAt)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p>没有其他人员的相邻同岗班次，本次按独立班结处理。</p>
              )}
              <label>
                交接说明
                <textarea
                  name="notes"
                  maxLength={300}
                  required={v.snapshot.pendingRefunds > 0}
                  placeholder="填写待办事项，请勿填写患者身份信息"
                />
              </label>
              {message && <p role="alert">{message}</p>}
              <footer>
                <button className="secondary" disabled={busy} type="button" onClick={close}>
                  取消
                </button>
                <button className="primary" disabled={busy}>
                  {mismatch ? '提交差异审批' : options.length ? '班结并交班' : '确认班结'}
                </button>
              </footer>
            </form>
          )}
        </>
      )}
    </Modal>
  )
}

function HandoverDialog({ h, close }: { h: Transfer; close: () => void }) {
  const { go, allowed } = useHospital()
  const save = useClinicalWrite()
  const [report, toggle] = useState(false),
    [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const action = h.canResolve ? 'handoverResolve' : report ? 'handoverReport' : 'handoverAccept'
  const button = h.canResolve ? '确认处理并办结' : report ? '提交异常' : '确认接班'
  return (
    <Modal
      title="窗口交接详情"
      close={() => {
        if (!busy) close()
      }}
    >
      <p>
        {windowName(h.from)} · <Badge value={transferStatus(h)} />
      </p>
      <div className="shift-lines">
        <div>
          <b>交班 · {name(h.from)}</b>
          <small>{shiftText(h.from)}</small>
        </div>
        {h.to && (
          <div>
            <b>接班 · {name(h.to)}</b>
            <small>{shiftText(h.to)}</small>
          </div>
        )}
      </div>
      {h.from.closing && <Totals value={h.from.closing} />}
      <p>交接说明 · {h.notes || '无'}</p>
      <small>提交时间 · {displayTime(h.createdAt)}</small>
      {h.exceptionReason && <p className="summary shift-note">{h.exceptionReason}</p>}
      {h.reviewer && <p>处理人 · {who(h.reviewer)}</p>}
      {h.confirmedAt && <p>办结时间 · {displayTime(h.confirmedAt)}</p>}
      {h.receiving && h.status === 'PENDING' && !h.canAccept && (
        <p className="summary">
          请在接班时段内签到并返岗后确认。
          {allowed('上下班签到') && (
            <button className="link" onClick={() => go('上下班签到')}>
              查看签到
            </button>
          )}
        </p>
      )}
      {h.canResolve && (
        <p className="summary">
          请核实实际交接和差异原因。办结仅解除交接限制，保留原始差额和流水。
        </p>
      )}
      <form
        className="shift-form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || !(report || h.canResolve || h.canAccept)) return
          const form = new FormData(e.currentTarget)
          if (!confirm('已核对交接信息，' + button + '？')) return
          setBusy(true)
          fail('')
          try {
            await save(
              path + action,
              'POST',
              {
                id: h.id,
                expectedVersion: h.version,
                ...(action === 'handoverAccept' ? {} : { reason: form.get('reason') }),
              },
              h.canResolve ? '交接异常已处理' : report ? '已上报异常' : '接班成功',
            )
            close()
          } catch (e) {
            fail((e as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        {(report || h.canResolve) && (
          <label>
            {report ? '异常原因' : '处理意见'}
            <textarea required name="reason" maxLength={200} />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          {h.canReport && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => toggle(!report)}
            >
              {report ? '取消上报' : '上报异常'}
            </button>
          )}
          {(report || h.canResolve || h.canAccept) && (
            <button className="primary" disabled={busy}>
              {button}
            </button>
          )}
        </footer>
      </form>
    </Modal>
  )
}

export default function WindowHandover() {
  const { page, go, allowed, reviewDay } = useHospital()
  const closing = page === '班结',
    admin = page === '交接班记录'
  const [day, pick] = useState(reviewDay ?? ''),
    [keyword, search] = useState(''),
    [status, filter] = useState(''),
    [rev, refresh] = useState(0)
  const [sheet, open] = useState<Shift>(),
    [transfer, view] = useState<Transfer>()
  const { value, error } = useQuery<List<Shift | Transfer>>(
    '/outpatient/window-' + (closing ? 'closings' : 'handovers') + (day ? '?day=' + day : ''),
    rev,
    30000,
  )
  const shifts = closing ? ((value?.rows ?? []) as Shift[]) : []
  const records = closing ? [] : ((value?.rows ?? []) as Transfer[])
  const matches = (s: string, state: string) =>
    (!status || state === status) && s.toLowerCase().includes(keyword.trim().toLowerCase())
  const target = closing ? '交接班管理' : admin ? '在岗监管' : '班结'
  return (
    <>
      <Title
        action={
          allowed(target) && (
            <button className="secondary" onClick={() => go(target)}>
              {target}
            </button>
          )
        }
      >
        {page}
      </Title>
      <section className="panel">
        <div className="filters">
          <input
            aria-label={closing ? '班次日期' : '交班日期'}
            type="date"
            min="2000-01-01"
            max="2099-12-31"
            value={day || value?.today || ''}
            onChange={(e) => {
              pick(e.target.value)
              filter('')
            }}
          />
          <input
            aria-label="搜索交接记录"
            placeholder="窗口、科室、姓名或工号"
            value={keyword}
            onChange={(e) => search(e.target.value)}
          />
          <select aria-label="状态" value={status} onChange={(e) => filter(e.target.value)}>
            <option value="">全部状态</option>
            {Array.from(
              new Set(
                [...shifts.map(next), ...records.map(transferStatus), status].filter(Boolean),
              ),
            ).map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <button
            className="secondary"
            onClick={() => {
              pick('')
              filter('')
              search('')
              refresh((v) => v + 1)
            }}
          >
            今天
          </button>
          <button className="link" onClick={() => refresh((v) => v + 1)}>
            <RefreshCw size={16} />
            刷新
          </button>
        </div>
        <p className="summary">
          {closing
            ? '按班次核对收退费和现金，跨日流水合并班结，日结仍按营业日单独办理。班结或交接完成后，请到「上下班签到」签退。'
            : '按交班日期查询，今天同时显示以往未办结的交接。' +
              (admin
                ? '现金差异和接班超时须核查后办结。'
                : '接班人签到后核实金额并确认，有疑问请上报异常。')}
        </p>
        {error ? (
          <p role="alert">{error}</p>
        ) : !value ? (
          <p>加载中…</p>
        ) : closing ? (
          !shifts.length ? (
            <Empty text="当天没有已签到班次" />
          ) : (
            <Table
              columns={['窗口 / 科室', '班次 / 岗位', '状态', '本班净额', '现金差额', '操作']}
              rows={shifts
                .filter((s) => matches(windowName(s) + name(s) + s.shiftName, next(s)))
                .map((s) => {
                  const waiting = s.incoming && ['PENDING', 'EXCEPTION'].includes(s.incoming.status)
                  return {
                    id: s.id,
                    cells: [
                      windowName(s),
                      shiftText(s),
                      <Badge value={next(s)} />,
                      s.closing ? money(s.closing.net) : '—',
                      s.closing ? money(s.closing.difference) : '—',
                      <div className="wc-buttons">
                        {s.closing ? (
                          <button className="link" onClick={() => open(s)}>
                            查看班结单
                          </button>
                        ) : s.status === 'IN_PROGRESS' && !waiting ? (
                          <button className="link" onClick={() => open(s)}>
                            核对班结
                          </button>
                        ) : null}
                        {(waiting || s.outgoing) && allowed('交接班管理') && (
                          <button className="link" onClick={() => go('交接班管理')}>
                            查看交接
                          </button>
                        )}
                        {s.closing && s.status === 'IN_PROGRESS' && allowed('上下班签到') && (
                          <button className="link" onClick={() => go('上下班签到')}>
                            查看签到
                          </button>
                        )}
                      </div>,
                    ],
                  }
                })}
            />
          )
        ) : !records.length ? (
          <Empty text="暂无窗口交接记录" />
        ) : (
          <Table
            columns={[
              '窗口 / 班次',
              '交班人',
              '接班人',
              '实点净额 / 差额',
              '提交时间',
              '状态',
              '操作',
            ]}
            rows={records
              .filter((h) =>
                matches(
                  windowName(h.from) + name(h.from) + (h.to ? name(h.to) : ''),
                  transferStatus(h),
                ),
              )
              .map((h) => ({
                id: h.id,
                cells: [
                  <div className="window-cell">
                    <b>{windowName(h.from)}</b>
                    <small>{shiftText(h.from)}</small>
                  </div>,
                  name(h.from),
                  h.to ? name(h.to) : '独立班结',
                  h.from.closing
                    ? money(h.from.closing.actualCash) + ' / ' + money(h.from.closing.difference)
                    : '—',
                  displayTime(h.createdAt),
                  <Badge value={transferStatus(h)} />,
                  <button className="link" onClick={() => view(h)}>
                    {h.canAccept ? '核对接班' : h.canResolve ? '处理异常' : '查看详情'}
                  </button>,
                ],
              }))}
          />
        )}
      </section>
      {sheet && <StatementDialog s={sheet} close={() => open(undefined)} />}
      {transfer && <HandoverDialog h={transfer} close={() => view(undefined)} />}
    </>
  )
}
