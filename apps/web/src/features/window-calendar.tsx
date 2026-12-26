import { useState } from 'react'
import { ChevronLeft, ChevronRight, Clock3, Plus, RefreshCw } from 'lucide-react'
import { useHospital, shiftDay } from './model'
import { RequestForm } from './window-request'
import { useQuery } from './api'
import { useClinicalWrite, displayTime } from './clinical-form'
import { Badge, Editor, Empty, Modal, Title } from './ui'
import {
  DraftDialog,
  Templates,
  states,
  duties,
  startDay,
  span,
  role,
  ref,
  path,
  type CalendarData,
  type Shift,
  type Draft,
} from './window-calendar-form'

const modes = ['日', '周', '月'] as const
type View = (typeof modes)[number]
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const monday = (day: string) => shiftDay(day, -((new Date(day).getUTCDay() + 6) % 7))
const month = (day: string, by: number) =>
  new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 + by, 1)).toISOString().slice(0, 10)
const valid = (day?: string) =>
  !!day &&
  /^20\d\d-\d\d-\d\d$/.test(day) &&
  Number.isFinite(Date.parse(day)) &&
  shiftDay(day, 0) === day
type Batch = { action: 'shiftCopy' | 'shiftPublish' | 'shiftCancel'; rows: Shift[] }
const actions = { shiftCopy: '复制到下周', shiftPublish: '发布排班', shiftCancel: '取消排班' }
export default function WindowCalendar({
  initialWindow,
  initialDay,
}: {
  initialWindow?: string
  initialDay?: string
}) {
  const { data, user, page, allowed, go } = useHospital()
  const admin = user.role === '超级管理员',
    self = user.role === '收费员'
  const dutyPage = admin ? '在岗监管' : '上下班签到'
  const requestPage = admin ? '调班审批' : '调班申请'
  const [applying, apply] = useState<Shift>()
  const canPublish = admin && data.windowPermissions?.includes('发布排班')
  const canTemplate = admin && data.windowPermissions?.includes('班次设置')
  const save = useClinicalWrite()
  const [mode, view] = useState<View>('周')
  const [anchor, choose] = useState(valid(initialDay) ? initialDay! : data.businessDay)
  const [windowId, select] = useState(initialWindow ?? '')
  const [dept, department] = useState('')
  const [login, person] = useState('')
  const [status, state] = useState('')
  const [revision, refresh] = useState(0)
  const [draft, edit] = useState<Draft>()
  const [templates, settings] = useState(false)
  const [focus, detail] = useState<Shift>()
  const [batch, confirm] = useState<Batch>()
  const from = mode === '月' ? month(anchor, 0) : mode === '周' ? monday(anchor) : anchor
  const to =
    mode === '月' ? shiftDay(month(anchor, 1), -1) : mode === '周' ? shiftDay(from, 6) : anchor
  const first = mode === '月' ? monday(from) : from
  const last = mode === '月' ? shiftDay(monday(to), 6) : to
  const days = Array.from(
    { length: Math.round((Date.parse(last) - Date.parse(first)) / 86400000) + 1 },
    (_, i) => shiftDay(first, i),
  )
  const move = (n: number) =>
    mode === '月' ? month(anchor, n) : shiftDay(anchor, n * (mode === '周' ? 7 : 1))
  const { value, error } = useQuery<CalendarData>(
    '/outpatient/window-calendar?from=' + from + '&to=' + to,
    revision,
  )
  const desks = value?.windows ?? []
  const desk = (id: string) => desks.find((w) => w.id === id)
  const today = value?.today ?? data.businessDay
  const windows = desks.filter(
    (w) => (!dept || w.department.code === dept) && (!windowId || w.id === windowId),
  )
  const byWindow = new Set(windows.map((w) => w.id))
  const people = Array.from(
    new Map(
      [
        ...windows.flatMap((w) => w.staff ?? []),
        ...(value?.rows ?? []).filter((s) => byWindow.has(s.windowId)).map((s) => s.cashier),
      ].map((p) => [p.login, p]),
    ).values(),
  )
  const rows = (value?.rows ?? []).filter(
    (s) =>
      byWindow.has(s.windowId) &&
      (!status || s.status === status) &&
      (!login || s.cashier.login === login),
  )
  const owned = rows.filter((s) => startDay(s) >= from && startDay(s) <= to)
  const drafts = owned.filter((s) => s.status === 'DRAFT' && Date.parse(s.startAt) > Date.now())
  const copyable = owned.filter((s) => !['EXCEPTION', 'CANCELLED'].includes(s.status))
  const reset = () => {
    select('')
    person('')
    department('')
    state('')
  }
  const openDay = (d: string) => {
    choose(d)
    view('日')
  }
  const add = (
    day: string,
    w = windowId || windows.find((x) => x.active && x.department.active)?.id || '',
  ) => edit({ day: day < today ? today : day, windowId: w, login })
  const byDay = new Map<string, Shift[]>()
  for (const s of rows) {
    const a = startDay(s),
      b = displayTime(s.endAt)
    const dates = [a]
    if (b.slice(0, 10) !== a && b.slice(11) !== '00:00') dates.push(b.slice(0, 10))
    for (const d of dates) {
      if (!byDay.has(d)) byDay.set(d, [])
      byDay.get(d)!.push(s)
    }
  }
  const chip = (s: Shift, d: string) => (
    <button
      key={s.id}
      type="button"
      className="wc-chip"
      data-status={s.status}
      onClick={() => detail(s)}
    >
      <b>
        {s.cashier.name} · {role(s)}
      </b>
      <span>{startDay(s) === d ? span(s) : '续班至 ' + displayTime(s.endAt).slice(11)}</span>
      <span>
        {s.shiftName} · {s.duty === 'ABSENT' ? duties.ABSENT : states[s.status]}
        {s.requestPending ? ' · 申请处理中' : ''}
      </span>
    </button>
  )
  const scope =
    mode === '月'
      ? from.slice(0, 4) + ' 年 ' + Number(from.slice(5, 7)) + ' 月'
      : mode === '周'
        ? from + ' 至 ' + to
        : anchor
  const firstBatch = batch?.rows[0]
  return (
    <>
      <Title
        action={
          <div className="wc-buttons">
            {allowed(dutyPage) && (
              <button className="secondary" onClick={() => go(dutyPage)}>
                <Clock3 />
                {dutyPage}
              </button>
            )}
            {allowed(requestPage) && (
              <button className="secondary" onClick={() => go(requestPage)}>
                {requestPage}
              </button>
            )}
            {canTemplate && (
              <button className="secondary" onClick={() => settings(true)} disabled={!value}>
                <Clock3 />
                班次设置
              </button>
            )}
            {admin && (
              <button className="primary" disabled={!value} onClick={() => add(anchor)}>
                <Plus />
                新增排班
              </button>
            )}
          </div>
        }
      >
        {page}
      </Title>
      <section className="panel wc-board">
        <div className="wc-bar">
          <div className="wc-buttons">
            <button
              className="icon"
              aria-label={'上一' + mode}
              disabled={!valid(move(-1))}
              onClick={() => choose(move(-1))}
            >
              <ChevronLeft />
            </button>
            <strong>{scope}</strong>
            <button
              className="icon"
              aria-label={'下一' + mode}
              disabled={!valid(move(1))}
              onClick={() => choose(move(1))}
            >
              <ChevronRight />
            </button>
            <button className="secondary" onClick={() => choose(today)}>
              今天
            </button>
            <input
              aria-label="定位日期"
              type="date"
              min="2000-01-01"
              max="2099-12-31"
              value={anchor}
              onChange={(e) => {
                if (valid(e.target.value)) choose(e.target.value)
              }}
            />
          </div>
          <div className="wc-buttons">
            <div className="wc-toggle">
              {modes.map((m) => (
                <button key={m} aria-pressed={mode === m} onClick={() => view(m)}>
                  {m}视图
                </button>
              ))}
            </div>
            <button className="icon" aria-label="刷新排班" onClick={() => refresh((n) => n + 1)}>
              <RefreshCw size={18} />
            </button>
          </div>
        </div>
        <div className="filters">
          {admin && (
            <select
              aria-label="科室筛选"
              value={dept}
              onChange={(e) => {
                department(e.target.value)
                select('')
                person('')
              }}
            >
              <option value="">全部科室</option>
              {Array.from(new Map(desks.map((w) => [w.department.code, w.department.name]))).map(
                ([k, n]) => (
                  <option key={k} value={k}>
                    {n}
                  </option>
                ),
              )}
            </select>
          )}
          <select
            aria-label="窗口筛选"
            value={windowId}
            onChange={(e) => {
              select(e.target.value)
              person('')
            }}
          >
            <option value="">全部窗口</option>
            {desks
              .filter((w) => !dept || w.department.code === dept)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} {w.code}
                </option>
              ))}
            {windowId && !desk(windowId) && <option value={windowId}>当前窗口无记录</option>}
          </select>
          {!self && (
            <select aria-label="收费员筛选" value={login} onChange={(e) => person(e.target.value)}>
              <option value="">全部收费员</option>
              {people.map((p) => (
                <option key={p.login} value={p.login}>
                  {p.name}（{p.login}）
                </option>
              ))}
              {login && !people.some((p) => p.login === login) && (
                <option value={login}>工号 {login}</option>
              )}
            </select>
          )}
          <select aria-label="排班状态" value={status} onChange={(e) => state(e.target.value)}>
            <option value="">全部状态</option>
            {Object.entries(states)
              .filter(([k]) => admin || k !== 'DRAFT')
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
          <button className="link" onClick={reset}>
            重置
          </button>
        </div>
        {!value ? (
          <Empty text={error || '正在加载排班…'} />
        ) : (
          <>
            <div className="wc-bar wc-count">
              <span>
                共 {rows.length} 条{admin ? ' · 可发布草稿 ' + drafts.length + ' 条' : ''} · 已发布{' '}
                {rows.filter((s) => s.status === 'PUBLISHED').length} 条
              </span>
              <div className="wc-buttons">
                {admin && mode === '周' && (
                  <button
                    className="secondary"
                    disabled={!copyable.length}
                    onClick={() => confirm({ action: 'shiftCopy', rows: copyable })}
                  >
                    复制到下周
                  </button>
                )}
                {canPublish && (
                  <button
                    className="secondary"
                    disabled={!drafts.length}
                    onClick={() => confirm({ action: 'shiftPublish', rows: drafts })}
                  >
                    发布草稿（{drafts.length}）
                  </button>
                )}
              </div>
            </div>
            {!windows.length ? (
              <>
                <Empty text={self ? '本期暂无已发布排班' : '暂无符合条件的收费窗口'} />
                {admin && allowed('收费窗口') && (
                  <button className="link" onClick={() => go('收费窗口')}>
                    前往收费窗口
                  </button>
                )}
              </>
            ) : mode === '月' ? (
              <div className="wc-month">
                {weekdays.map((k) => (
                  <strong key={k}>周{k}</strong>
                ))}
                {days.map((d) => {
                  const shifts = byDay.get(d) ?? []
                  return (
                    <button
                      key={d}
                      aria-label={d + ' 排班 ' + shifts.length + ' 条'}
                      disabled={d < from || d > to}
                      data-today={d === today}
                      onClick={() => openDay(d)}
                    >
                      <b>
                        {Number(d.slice(-2))}
                        {d === today ? ' 今天' : ''}
                      </b>
                      {shifts.slice(0, 2).map((s) => (
                        <span key={s.id} data-status={s.status}>
                          {s.cashier.name} · {s.shiftName}
                        </span>
                      ))}
                      {shifts.length > 2 && <small>共 {shifts.length} 条</small>}
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="table-wrap">
                <table className={'wc-grid ' + (mode === '日' ? 'wc-single' : '')}>
                  <thead>
                    <tr>
                      <th>收费窗口</th>
                      {days.map((d) => (
                        <th key={d} data-today={d === today}>
                          <button className="link" onClick={() => openDay(d)}>
                            周{weekdays[(new Date(d).getUTCDay() + 6) % 7]} {d.slice(5)}
                            {d === today ? ' · 今天' : ''}
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {windows.map((w) => (
                      <tr key={w.id}>
                        <th scope="row">
                          <b>{w.name}</b>
                          <small>
                            {w.department.name} · {w.code}
                          </small>
                          <small>{w.location}</small>
                          <small>{w.active ? w.serviceHours || '时间待补充' : '已停用'}</small>
                        </th>
                        {days.map((d) => {
                          const list = (byDay.get(d) ?? []).filter((s) => s.windowId === w.id)
                          const editable = admin && w.active && w.department.active && d >= today
                          return (
                            <td key={d} data-today={d === today}>
                              <div className="wc-slots">
                                {list.map((s) => chip(s, d))}
                                {editable ? (
                                  <button
                                    className="wc-add"
                                    aria-label={w.name + ' ' + d + ' 新增排班'}
                                    onClick={() => add(d, w.id)}
                                  >
                                    <Plus size={16} />
                                    {mode === '日' ? '新增排班' : ''}
                                  </button>
                                ) : (
                                  !list.length && <small>—</small>
                                )}
                              </div>
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <small>
              {mode === '月' ? '点击日期查看当日安排。' : '点击班次查看详情。'}
              {admin
                ? '批量操作仅包含筛选范围内开始的班次。已过开始时间的草稿请编辑或取消。草稿发布后相关人员才可见。'
                : '仅显示已发布过的班次。'}
            </small>
          </>
        )}
      </section>

      {templates && value && <Templates items={value.templates} close={() => settings(false)} />}
      {applying && <RequestForm initial={applying} close={() => apply(undefined)} />}
      {draft && value && (
        <DraftDialog
          initial={draft}
          data={value}
          close={() => edit(undefined)}
          done={(day) => {
            edit(undefined)
            choose(day)
            reset()
          }}
        />
      )}
      {focus && (
        <Modal title="排班详情" close={() => detail(undefined)}>
          <div className="window-shift">
            <div className="row between">
              <b>
                {focus.cashier.name}（{focus.cashier.login}） · {role(focus)}
              </b>
              <Badge value={focus.duty === 'ABSENT' ? duties.ABSENT : states[focus.status]} />
            </div>
            <span>
              {desk(focus.windowId)?.department.name} · {desk(focus.windowId)?.name} ·{' '}
              {desk(focus.windowId)?.location}
            </span>
            <p className="summary">
              {focus.shiftName} · {displayTime(focus.startAt)} 至 {displayTime(focus.endAt)}
            </p>
            {focus.duty && !['DRAFT', 'CANCELLED'].includes(focus.status) && (
              <span>值班状态 · {duties[focus.duty]}</span>
            )}
            {focus.remark && <span style={{ whiteSpace: 'pre-wrap' }}>{focus.remark}</span>}
            {focus.requestPending && (
              <p className="summary">
                已有申请正在处理，批复前仍按原班次执行。
                <button className="link" onClick={() => go(requestPage)}>
                  查看申请
                </button>
              </p>
            )}
          </div>
          {self &&
            allowed('调班申请') &&
            !focus.requestPending &&
            focus.status === 'PUBLISHED' &&
            Date.parse(focus.startAt) > Date.now() && (
              <footer>
                <button
                  className="primary"
                  onClick={() => {
                    detail(undefined)
                    apply(focus)
                  }}
                >
                  申请调班、换班或请假
                </button>
              </footer>
            )}
          {admin && (
            <footer className="wc-buttons">
              {(focus.status === 'DRAFT' ||
                (canPublish && focus.status === 'PUBLISHED' && !focus.requestPending)) && (
                <button
                  className="link danger"
                  onClick={() => {
                    confirm({ action: 'shiftCancel', rows: [focus] })
                    detail(undefined)
                  }}
                >
                  取消排班
                </button>
              )}
              {focus.status === 'DRAFT' && (
                <>
                  <button
                    className="secondary"
                    onClick={() => {
                      edit({ day: startDay(focus), windowId: focus.windowId, item: focus })
                      detail(undefined)
                    }}
                  >
                    编辑草稿
                  </button>
                  {canPublish && Date.parse(focus.startAt) > Date.now() && (
                    <button
                      className="primary"
                      onClick={() => {
                        confirm({ action: 'shiftPublish', rows: [focus] })
                        detail(undefined)
                      }}
                    >
                      发布排班
                    </button>
                  )}
                </>
              )}
            </footer>
          )}
        </Modal>
      )}
      {batch && firstBatch && (
        <Editor
          title={actions[batch.action]}
          button="确认"
          close={() => confirm(undefined)}
          description={
            (batch.rows.length === 1
              ? desk(firstBatch.windowId)?.name +
                ' · ' +
                firstBatch.cashier.name +
                ' · ' +
                startDay(firstBatch) +
                ' ' +
                span(firstBatch)
              : scope + '，已选 ' + batch.rows.length + ' 条。') +
            (batch.action === 'shiftCopy'
              ? ' 将所选班次顺延 7 天，保存为草稿。遇到冲突整批不写入。'
              : batch.action === 'shiftPublish'
                ? ' 发布后将向对应收费员和科室主任展示，无法直接编辑。'
                : ' 取消后将保留原记录。')
          }
          fields={batch.action === 'shiftCancel' ? [{ name: '取消原因' }] : []}
          submit={async (f) => {
            if (batch.rows.length > 100) return '一次最多处理 100 条，请缩小筛选范围'
            await save(
              path + batch.action,
              'POST',
              batch.action === 'shiftCancel'
                ? { ...ref(firstBatch), reason: f.取消原因 }
                : { items: batch.rows.map(ref) },
              actions[batch.action] + '成功',
            )
            if (batch.action === 'shiftCopy') {
              choose(shiftDay(anchor, 7))
              state('DRAFT')
            } else state('')
          }}
        />
      )}
    </>
  )
}
