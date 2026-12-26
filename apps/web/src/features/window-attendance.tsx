import { useEffect, useState } from 'react'
import { RefreshCw, Clock3, UserCheck, UserMinus, AlertCircle, CalendarDays } from 'lucide-react'
import { useHospital } from './model'
import { useQuery } from './api'
import { displayTime, useClinicalWrite } from './clinical-form'
import { Badge, Editor, Empty, Metrics, Modal, Table, Title } from './ui'
import { type Shift, type Desk, ref, role, span, startDay, path } from './window-calendar-form'

const commands = {
  SIGN_IN: ['shiftIn', '上班签到'],
  LEAVE: ['shiftLeave', '暂离'],
  RESUME: ['shiftResume', '返岗'],
  SIGN_OUT: ['shiftOut', '下班签退'],
  ABSENCE: ['shiftAbsent', '确认缺勤'],
  RELEASE: ['shiftRelease', '释放订单'],
} as const
type Command = keyof typeof commands
type Entry = { event: Exclude<Command, 'RELEASE'> | 'BEGIN_HANDOVER'; reason: string; time: string }
type Row = Shift & {
  window: Desk & { scheduleEnabled: boolean }
  label: string
  actions: Command[]
  signIn?: string
  signOut?: string
  lateMinutes: number
  earlyMinutes: number
  events: Entry[]
  claims: number
  needsClosing: boolean
}
type Attendance = { day: string; today: string; now: string; rows: Row[] }
const endpoint = '/outpatient/window-attendance'
const issue = (r: Row) => ['缺勤', '超时未签退', '已过未签到', '异常', '交接异常'].includes(r.label)
const names = (r: Row) =>
  [r.window.department.name, r.window.name, r.window.code, r.cashier.name, r.cashier.login].join(
    ' · ',
  )
const canRelease = (s: Row) => s.claims > 0 && s.status === 'IN_PROGRESS'

function Status({ row }: { row: Row }) {
  return (
    <div className="window-cell">
      <Badge value={row.label} />
      {row.lateMinutes > 0 && <small>迟到 {row.lateMinutes} 分钟</small>}
      {row.earlyMinutes > 0 && <small>提前签退 {row.earlyMinutes} 分钟</small>}
      {canRelease(row) && <small>已认领 {row.claims} 笔待收订单</small>}
      {row.needsClosing && <small>签退前需班结</small>}
      {row.label === '等待交班' && <small>请联系上一班收费员提交交班</small>}
    </div>
  )
}

function Controls({ row, now, compact = false }: { row: Row; now: string; compact?: boolean }) {
  const { data, user, go, allowed } = useHospital()
  const [action, choose] = useState<Command>()
  const [log, view] = useState(false)
  const save = useClinicalWrite()
  const personal = user.role === '收费员'
  const release = personal && canRelease(row) && data.permissions.includes('门诊收费')
  const early = action === 'SIGN_OUT' && Date.parse(now) < Date.parse(row.endAt)
  const reason = action === 'LEAVE' || action === 'ABSENCE' || early
  const label = action ? commands[action][1] : ''
  const warning =
    action === 'ABSENCE'
      ? '核实缺勤后，班次将以缺勤状态结束，不会替收费员补签。'
      : action === 'RELEASE'
        ? '将释放本班本人认领的 ' + row.claims + ' 笔待收订单，其他收费员可重新认领。'
        : action === 'SIGN_OUT'
          ? '签退后本班不能再次签到。' + (early ? '本次属于提前签退。' : '')
          : action === 'LEAVE'
            ? '暂离期间暂停办理窗口业务，返岗后可继续。'
            : action === 'SIGN_IN'
              ? '请确认已到达该窗口。签到后会将它设为当前工作窗口。'
              : '请确认已返回该窗口。'
  return (
    <div className="wc-buttons">
      {personal &&
        allowed('班结') &&
        row.status === 'IN_PROGRESS' &&
        ['在岗', '超时未签退'].includes(row.label) && (
          <button className="link" onClick={() => go('班结')}>
            办理班结
          </button>
        )}
      {['待接班', '交班中', '交接异常'].includes(row.label) &&
        allowed(personal ? '交接班管理' : '交接班记录') && (
          <button className="link" onClick={() => go(personal ? '交接班管理' : '交接班记录')}>
            查看交接
          </button>
        )}
      {row.actions.map((k) => (
        <button
          key={k}
          className={k === 'SIGN_IN' || k === 'RESUME' ? 'primary' : 'link'}
          onClick={() => choose(k)}
        >
          {commands[k][1]}
        </button>
      ))}
      {release && (
        <button className="link" onClick={() => choose('RELEASE')}>
          释放订单
        </button>
      )}
      {!compact && (
        <button className="link" onClick={() => view(true)}>
          记录
        </button>
      )}
      {!compact && personal && row.label === '在岗' && data.permissions.includes('收费工作台') && (
        <button
          className="link"
          onClick={() => {
            sessionStorage.setItem('hos.window.' + user.id + '.' + user.dept, row.windowId)
            go('收费工作台')
          }}
        >
          去工作台
        </button>
      )}
      {log && (
        <Modal title="考勤记录" close={() => view(false)}>
          <p className="summary">
            {names(row)}
            <br />
            {startDay(row)} · {row.shiftName} · {span(row)} · {role(row)}
          </p>
          {!row.events.length && <Empty text="本班暂无考勤记录" />}
          {row.events.map((e, i) => (
            <div className="window-shift" key={i}>
              <div className="row between">
                <b>{e.event === 'BEGIN_HANDOVER' ? '开始交班' : commands[e.event][1]}</b>
                <small>{displayTime(e.time)}</small>
              </div>
              {e.reason && <span>{e.reason}</span>}
            </div>
          ))}
        </Modal>
      )}
      {action && (
        <Editor
          title={label}
          close={() => choose(undefined)}
          description={names(row) + ' · ' + startDay(row) + ' ' + span(row) + '。' + warning}
          button={'确认' + label}
          fields={
            reason
              ? [{ name: '原因', type: 'textarea', placeholder: '请填写原因，最多 120 字' }]
              : []
          }
          submit={async (f) => {
            if (f.原因 && f.原因.length > 120) return '原因最多 120 字'
            const extra = action === 'RELEASE' ? { count: row.claims } : { reason: f.原因 }
            await save(
              path + commands[action][0],
              'POST',
              { ...ref(row), ...extra },
              label + '成功',
            )
            if (action === 'SIGN_IN' || action === 'RESUME')
              sessionStorage.setItem('hos.window.' + user.id + '.' + user.dept, row.windowId)
          }}
        />
      )}
    </div>
  )
}

export function useWindowDuty(windowId?: string) {
  const [revision, refresh] = useState(0)
  const { value, error } = useQuery<Attendance>(windowId ? endpoint : '', revision, 30000)
  const rows = value?.rows.filter((s) => s.windowId === windowId) ?? []
  const row =
    rows.find((s) => s.status === 'IN_PROGRESS') ??
    rows.find((s) => s.actions.includes('SIGN_IN')) ??
    rows.find((s) => s.label === '未到班') ??
    rows.at(-1)
  // 按服务器时间计算班次边界，避免等到下一轮轮询才收起办理入口。
  const boundary = row?.label === '未到班' ? row.startAt : row?.endAt
  useEffect(() => {
    if (!boundary || !value) return
    const delay = Date.parse(boundary) - Date.parse(value.now)
    if (delay <= 0 || delay > 30000) return
    const id = setTimeout(() => refresh((v) => v + 1), delay)
    return () => clearTimeout(id)
  }, [boundary, value])
  return { row, value, error }
}

export function DutyBar({ row, value, error }: ReturnType<typeof useWindowDuty>) {
  const { go } = useHospital()
  return (
    <section className="panel duty-bar">
      {row && value ? (
        <>
          <div>
            <b>
              {row.shiftName} · {role(row)}
            </b>
            <small>
              {startDay(row)} {span(row)}
            </small>
          </div>
          <Status row={row} />
          <Controls key={row.id + ':' + row.version} row={row} now={value.now} compact />
        </>
      ) : (
        <span>{error || (value ? '本窗口今日暂无排班，请核对所选窗口。' : '正在核对班次…')}</span>
      )}
      <button className="link" onClick={() => go('上下班签到')}>
        全部班次
      </button>
    </section>
  )
}

export default function WindowAttendance() {
  const { page, user, allowed, go, reviewDay } = useHospital()
  const admin = user.role === '超级管理员'
  const [day, choose] = useState(reviewDay ?? '')
  const [status, filter] = useState('')
  const [key, search] = useState('')
  const [revision, refresh] = useState(0)
  const { value, error } = useQuery<Attendance>(
    endpoint + (day ? '?day=' + day : ''),
    revision,
    30000,
  )
  const rows = value?.rows ?? []
  const results = rows.filter(
    (r) =>
      (!status || r.label === status) && names(r).toLowerCase().includes(key.trim().toLowerCase()),
  )
  const calendar = admin ? '收费窗口排班' : '我的排班'
  return (
    <>
      <Title
        action={
          allowed(calendar) && (
            <button className="secondary" onClick={() => go(calendar)}>
              <CalendarDays />
              {calendar}
            </button>
          )
        }
      >
        {page}
      </Title>
      {admin && value && (
        <Metrics
          items={[
            ['在岗', rows.filter((r) => r.label === '在岗').length, UserCheck, 'green'],
            ['待签到', rows.filter((r) => r.label === '待签到').length, Clock3, 'blue'],
            ['暂离', rows.filter((r) => r.label === '暂离').length, UserMinus, 'orange'],
            ['异常及逾期', rows.filter(issue).length, AlertCircle, 'aqua'],
          ]}
        />
      )}
      <section className="panel">
        <div className="filters">
          <input
            aria-label="考勤日期"
            type="date"
            min="2000-01-01"
            max="2099-12-31"
            value={day || value?.today || ''}
            onChange={(e) => {
              choose(e.target.value)
              filter('')
            }}
          />
          <button
            className="secondary"
            onClick={() => {
              choose('')
              filter('')
              search('')
              refresh((n) => n + 1)
            }}
          >
            今天
          </button>
          <input
            aria-label="搜索考勤"
            placeholder={admin ? '窗口、科室、姓名或工号' : '搜索窗口'}
            value={key}
            onChange={(e) => search(e.target.value)}
          />
          <select aria-label="考勤状态" value={status} onChange={(e) => filter(e.target.value)}>
            <option value="">全部状态</option>
            {Array.from(new Set([...rows.map((s) => s.label), status].filter(Boolean))).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <button className="secondary" onClick={() => refresh((n) => n + 1)}>
            <RefreshCw />
            刷新
          </button>
        </div>
        {!value ? (
          <Empty text={error || '正在读取考勤…'} />
        ) : (
          <>
            <p className="summary">
              {admin
                ? '按班次统计，未签到的过期班次需核实后才能确认缺勤。'
                : '班次开始后可签到，暂离后请先返岗。签退前请完成收款或释放认领订单。'}
              {value.day === value.today ? ' 今日列表包含此前尚未签退的班次。' : ''}更新时间{' '}
              {displayTime(value.now).slice(11)}，每 30 秒刷新。
            </p>
            {!results.length ? (
              <Empty text={status || key ? '没有符合条件的班次' : '当日暂无已发布班次'} />
            ) : (
              <Table
                columns={[
                  '窗口 / 科室',
                  ...(admin ? ['收费员'] : []),
                  '班次 / 岗位',
                  '状态',
                  '签到 / 签退时间',
                  '操作',
                ]}
                rows={results.map((s) => ({
                  id: s.id,
                  cells: [
                    <div key="desk" className="window-cell">
                      <b>{s.window.name}</b>
                      <small>
                        {s.window.department.name} · {s.window.location || s.window.code}
                      </small>
                    </div>,
                    ...(admin
                      ? [
                          <div key="person" className="window-cell">
                            {s.cashier.name}
                            <small>{s.cashier.login}</small>
                          </div>,
                        ]
                      : []),
                    <div key="time" className="window-cell">
                      {s.shiftName} · {role(s)}
                      <small>
                        {startDay(s)} {span(s)}
                      </small>
                    </div>,
                    <Status key="status" row={s} />,
                    <div key="events" className="window-cell">
                      <span>{s.signIn ? displayTime(s.signIn) : '—'}</span>
                      <small>{s.signOut ? displayTime(s.signOut) : '—'}</small>
                    </div>,
                    <Controls key={s.id + ':' + s.version} row={s} now={value.now} />,
                  ],
                }))}
              />
            )}
            {!admin && rows.some((s) => s.label === '未启用排班控制') && (
              <p className="summary">
                未开启排班控制的窗口沿用原有授权，无需签到。需要考勤时请联系管理员在「收费窗口 →
                窗口排班」启用。
              </p>
            )}
          </>
        )}
      </section>
    </>
  )
}
