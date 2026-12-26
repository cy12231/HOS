import { useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { useHospital } from './model'
import { useList, useQuery } from './api'
import { displayTime, localTime, useClinicalWrite } from './clinical-form'
import { path, type Person } from './window-calendar-form'
import { Badge, Empty, Modal, Table, Title } from './ui'
import { dayOf, shiftText, type ReceiptShift } from './portal'

const types = { CHANGE: '调班', SWAP: '换班', LEAVE: '请假' }
const labels = {
  WAITING_PARTNER: '待同事确认',
  PENDING: '待审批',
  APPROVED: '已通过',
  REJECTED: '已拒绝',
  CANCELLED: '已撤回',
  EXPIRED: '已过期',
}
type Kind = keyof typeof types
type Slot = ReceiptShift & {
  id: string
  version: number
  window: { name: string; department: { name: string } }
}
type Partner = Slot & { member: { user: Person } }
type Row = {
  id: string
  version: number
  kind: Kind
  status: keyof typeof labels
  mine: boolean
  applicant: Person
  replacement?: Person
  reviewer?: Person
  schedule: Slot
  target?: Slot
  requestedStart?: string
  requestedEnd?: string
  reason?: string
  reviewNote?: string
  createdAt: string
  reviewedAt?: string
  partnerConfirmedAt?: string
  deadline: string
}
const person = (p: Person) => p.name + '（' + p.login + '）'
const shift = (s: Slot) => s.window.name + ' · ' + shiftText(s)
const change = (r: Row) =>
  r.target && r.replacement
    ? '与' + person(r.replacement) + '交换 · ' + shift(r.target)
    : r.requestedStart && r.requestedEnd
      ? displayTime(r.requestedStart) + ' 至 ' + displayTime(r.requestedEnd)
      : r.replacement
        ? '整班请假，由' + person(r.replacement) + '代班'
        : '整班请假，未指定代班人'
const options = '/outpatient/window-request-options?day='

export function RequestForm({
  initial,
  close,
}: {
  initial?: { id: string; startAt: string }
  close: () => void
}) {
  const { data } = useHospital()
  const save = useClinicalWrite()
  const [kind, choose] = useState<Kind>('CHANGE')
  const [day, pick] = useState(initial ? dayOf(initial.startAt) : data.businessDay)
  const [id, select] = useState(initial?.id ?? '')
  const [otherDay, other] = useState(day)
  const [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const mine = useQuery<{ rows: Slot[] }>(day ? options + day : '')
  const rows = mine.value?.rows ?? []
  const source = rows.find((x) => x.id === id)
  const candidates = useQuery<{ targets: Partner[]; people: Person[] }>(
    source && kind !== 'CHANGE' && otherDay ? options + otherDay + '&id=' + source.id : '',
  )
  const targets = candidates.value?.targets ?? []
  const people = candidates.value?.people ?? []
  return (
    <Modal
      title="新增调班申请"
      close={() => {
        if (!busy) close()
      }}
    >
      <p className="summary">
        仅限本人尚未开始的已发布班次。涉及换班或代班时，先由对方确认，管理员批准后生效。
      </p>
      <form
        className="shift-form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || !source) return
          const f = new FormData(e.currentTarget)
          const target = targets.find((s) => s.id === f.get('target'))
          if (kind === 'SWAP' && !target) return fail('请选择对方班次')
          const extra =
            kind === 'CHANGE'
              ? { day: f.get('day'), start: f.get('start'), end: f.get('end') }
              : kind === 'SWAP'
                ? { targetId: target?.id, targetVersion: target?.version }
                : { login: f.get('login') || '' }
          setBusy(true)
          fail('')
          try {
            await save(
              path + 'shiftApply',
              'POST',
              {
                id: source.id,
                expectedVersion: source.version,
                kind,
                ...extra,
                reason: f.get('reason'),
              },
              types[kind] + '申请已提交',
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
          申请类型
          <select
            value={kind}
            onChange={(e) => {
              choose(e.target.value as Kind)
              other(day)
              fail('')
            }}
          >
            {Object.entries(types).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          原班次日期
          <input
            type="date"
            required
            min={data.businessDay}
            value={day}
            onChange={(e) => {
              pick(e.target.value)
              select('')
              other(e.target.value)
              fail('')
            }}
          />
        </label>
        <label>
          我的班次
          <select
            required
            value={source?.id ?? ''}
            onChange={(e) => {
              select(e.target.value)
              fail('')
            }}
          >
            <option value="">
              {!mine.value ? '请选择日期' : rows.length ? '请选择原班次' : '当天无可申请的班次'}
            </option>
            {rows.map((s) => (
              <option key={s.id} value={s.id}>
                {shift(s)}
              </option>
            ))}
          </select>
        </label>
        {source && (
          <div className="shift-form" key={kind + source.id}>
            {kind === 'CHANGE' ? (
              <>
                <label>
                  调整至
                  <input
                    type="date"
                    name="day"
                    required
                    min={data.businessDay}
                    defaultValue={day}
                  />
                </label>
                <div className="request-time">
                  <label>
                    开始时间
                    <input
                      type="time"
                      name="start"
                      required
                      defaultValue={localTime(source.startAt).slice(11)}
                    />
                  </label>
                  <label>
                    结束时间
                    <input
                      type="time"
                      name="end"
                      required
                      defaultValue={localTime(source.endAt).slice(11)}
                    />
                  </label>
                </div>
                <small>窗口和岗位保持不变，结束时间早于开始时间时按次日计算。</small>
              </>
            ) : kind === 'SWAP' ? (
              <>
                <label>
                  对方班次日期
                  <input
                    type="date"
                    required
                    min={data.businessDay}
                    value={otherDay}
                    onChange={(e) => other(e.target.value)}
                  />
                </label>
                <label>
                  交换班次
                  <select key={otherDay} required name="target" defaultValue="">
                    <option value="">
                      {!candidates.value
                        ? '请选择日期'
                        : targets.length
                          ? '请选择同事及班次'
                          : '当天暂无符合条件的班次'}
                    </option>
                    {targets.map((s) => (
                      <option key={s.id} value={s.id}>
                        {person(s.member.user)} · {shift(s)}
                      </option>
                    ))}
                  </select>
                </label>
                <small>只列出本科室、同岗位、双方均有窗口授权的已发布班次。</small>
              </>
            ) : (
              <>
                <label>
                  整班代班人
                  <select name="login" defaultValue="">
                    <option value="">暂不指定，由管理员另行安排</option>
                    {people.map((p) => (
                      <option key={p.login} value={p.login}>
                        {person(p)}
                      </option>
                    ))}
                  </select>
                </label>
                <small>整班请假获批后，原班次取消。未指定代班人员时将产生岗位空缺。</small>
              </>
            )}
          </div>
        )}
        <label>
          申请原因
          <textarea
            name="reason"
            required
            maxLength={200}
            placeholder="请简要说明原因，仅本人和审批人员可见"
          />
        </label>
        {(error || mine.error || candidates.error) && (
          <p role="alert">{error || mine.error || candidates.error}</p>
        )}
        <footer>
          <button type="button" disabled={busy} className="secondary" onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={
              busy ||
              !source ||
              (kind !== 'CHANGE' && !candidates.value) ||
              (kind === 'SWAP' && !targets.length)
            }
          >
            提交申请
          </button>
        </footer>
      </form>
    </Modal>
  )
}

function Details({
  r,
  admin,
  publish,
  close,
}: {
  r: Row
  admin: boolean
  publish: boolean
  close: () => void
}) {
  const save = useClinicalWrite()
  const [busy, setBusy] = useState(false),
    [error, fail] = useState(''),
    [note, edit] = useState(''),
    [vacancy, confirmVacancy] = useState(false)
  const pending = r.status === 'PENDING',
    invited = r.status === 'WAITING_PARTNER'
  const decision = admin ? pending : !r.mine && invited
  const gap = admin && r.kind === 'LEAVE' && !r.replacement
  async function decide(agree?: boolean) {
    if (busy) return
    if (agree === false && !note.trim()) return fail('请填写拒绝原因')
    if (agree && gap && !vacancy) return fail('请先确认空缺班次')
    const label =
      agree === undefined
        ? '撤回申请'
        : admin
          ? agree
            ? '批准并更新排班'
            : '驳回申请'
          : agree
            ? '同意并提交审批'
            : '拒绝邀请'
    if (!confirm('确认' + label + '？')) return
    setBusy(true)
    fail('')
    try {
      const action = agree === undefined ? 'shiftWithdraw' : admin ? 'shiftReview' : 'shiftPartner'
      await save(
        path + action,
        'POST',
        {
          id: r.id,
          expectedVersion: r.version,
          ...(agree === undefined
            ? {}
            : { agree, note, ...(admin ? { confirmVacancy: vacancy } : {}) }),
        },
        '操作成功',
      )
      close()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={types[r.kind] + '申请详情'}
      close={() => {
        if (!busy) close()
      }}
    >
      <p>
        {person(r.applicant)} · {r.schedule.window.department.name} ·{' '}
        <Badge value={labels[r.status]} />
      </p>
      <div className="shift-lines">
        <div>
          <b>原班次</b>
          <span>{shift(r.schedule)}</span>
        </div>
        <div>
          <b>申请安排</b>
          <span>{change(r)}</span>
        </div>
        {r.reason && (
          <div>
            <b>申请原因</b>
            <span>{r.reason}</span>
          </div>
        )}
        <div>
          <b>提交时间</b>
          <span>{displayTime(r.createdAt)}</span>
        </div>
        {r.partnerConfirmedAt && (
          <div>
            <b>同事确认</b>
            <span>{displayTime(r.partnerConfirmedAt)}</span>
          </div>
        )}
        {r.reviewedAt && r.reviewer && (
          <div>
            <b>审批人员</b>
            <span>
              {person(r.reviewer)} · {displayTime(r.reviewedAt)}
            </span>
          </div>
        )}
        {r.reviewNote && (
          <div>
            <b>{r.reviewer ? '审批意见' : '同事反馈'}</b>
            <span>{r.reviewNote}</span>
          </div>
        )}
      </div>
      {(pending || invited) && (
        <p className="summary">
          请在 {displayTime(r.deadline)} 前完成审批。逾期自动失效，原排班继续生效。
        </p>
      )}
      {r.status === 'EXPIRED' && <p className="summary">申请已过期，原排班未因本次申请改变。</p>}
      {decision && (
        <div className="shift-form">
          {gap && (
            <label className="request-gap">
              <input
                type="checkbox"
                checked={vacancy}
                onChange={(e) => confirmVacancy(e.target.checked)}
              />
              我已确认该班次将空缺，需另行安排人员。
            </label>
          )}
          {admin && !publish && <p role="alert">批准申请需要收费窗口排班和发布排班权限。</p>}
          {admin ? (
            <label>
              审批意见
              <textarea
                maxLength={200}
                value={note}
                placeholder="驳回时必填"
                onChange={(e) => edit(e.target.value)}
              />
            </label>
          ) : (
            <label>
              拒绝原因
              <textarea
                maxLength={200}
                value={note}
                placeholder="仅拒绝邀请时填写"
                onChange={(e) => edit(e.target.value)}
              />
            </label>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        {!admin && r.mine && (pending || invited) && (
          <button className="secondary" disabled={busy} onClick={() => void decide()}>
            撤回申请
          </button>
        )}
        {decision && (
          <>
            <button className="secondary" disabled={busy} onClick={() => void decide(false)}>
              {admin ? '驳回申请' : '拒绝邀请'}
            </button>
            <button
              className="primary"
              disabled={busy || (admin && !publish) || (gap && !vacancy)}
              onClick={() => void decide(true)}
            >
              {admin ? '批准并更新排班' : '同意换班或代班'}
            </button>
          </>
        )}
      </footer>
    </Modal>
  )
}

export default function WindowRequests() {
  const { page, user, go, allowed } = useHospital()
  const admin = user.role === '超级管理员'
  const calendar = admin ? '收费窗口排班' : '我的排班'
  const [kind, choose] = useState(''),
    [status, filter] = useState(admin ? 'PENDING' : ''),
    [view, scope] = useState('')
  const [draft, edit] = useState(''),
    [keyword, search] = useState(''),
    [rev, refresh] = useState(0)
  const [adding, add] = useState(false),
    [row, show] = useState<Row>()
  const { rows, value, loading, error, remote } = useList<Row, { canPublish: boolean }>(
    '/outpatient/window-requests',
    { view, kind, status, keyword },
    rev,
  )
  return (
    <>
      <Title
        action={
          <div className="wc-buttons">
            {allowed(calendar) && (
              <button className="secondary" onClick={() => go(calendar)}>
                {calendar}
              </button>
            )}
            {!admin && (
              <button className="primary" onClick={() => add(true)}>
                <Plus />
                新增申请
              </button>
            )}
          </div>
        }
      >
        {page}
      </Title>
      <section className="panel">
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault()
            search(draft.trim())
            refresh((n) => n + 1)
          }}
        >
          {!admin && (
            <select aria-label="处理范围" value={view} onChange={(e) => scope(e.target.value)}>
              <option value="">全部相关</option>
              <option value="mine">我发起的</option>
              <option value="partner">邀请我的</option>
            </select>
          )}
          <select aria-label="申请类型" value={kind} onChange={(e) => choose(e.target.value)}>
            <option value="">全部类型</option>
            {Object.entries(types).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select aria-label="申请状态" value={status} onChange={(e) => filter(e.target.value)}>
            <option value="">全部状态</option>
            {Object.entries(labels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <input
            placeholder="申请人、工号或窗口"
            value={draft}
            maxLength={48}
            onChange={(e) => edit(e.target.value)}
          />
          <button className="secondary">查询</button>
          <button className="link" type="button" onClick={() => refresh((n) => n + 1)}>
            <RefreshCw size={16} />
            刷新
          </button>
        </form>
        <p className="summary">
          {admin
            ? '换班和指定代班需先由同事确认。批准后立即更新排班，驳回不影响原班次。'
            : '换班和请假代班邀请可在「邀请我的」中确认。审批通过前，请按原排班到岗。'}
        </p>
        {loading || error ? (
          <Empty text={error || '正在加载申请…'} />
        ) : (
          <Table
            columns={['申请人 / 类型', '窗口 / 原班次', '申请安排', '提交时间', '状态', '操作']}
            remote={remote}
            rows={rows.map((r) => ({
              id: r.id,
              cells: [
                <div className="window-cell">
                  <b>{person(r.applicant)}</b>
                  <small>{types[r.kind]}</small>
                </div>,
                <div className="window-cell">
                  <b>{r.schedule.window.name}</b>
                  <small>{shiftText(r.schedule)}</small>
                </div>,
                <div className="request-change">{change(r)}</div>,
                displayTime(r.createdAt),
                <Badge value={labels[r.status]} />,
                <button className="link" onClick={() => show(r)}>
                  {admin && r.status === 'PENDING'
                    ? '审批'
                    : !admin && !r.mine && r.status === 'WAITING_PARTNER'
                      ? '处理邀请'
                      : '查看详情'}
                </button>,
              ],
            }))}
          />
        )}
      </section>
      {adding && <RequestForm close={() => add(false)} />}
      {row && (
        <Details
          r={row}
          admin={admin}
          publish={!!value?.canPublish}
          close={() => show(undefined)}
        />
      )}
    </>
  )
}
