import { useState } from 'react'
import { CalendarDays, RefreshCw } from 'lucide-react'
import { useHospital } from './model'
import { useQuery } from './api'
import { useClinicalWrite, displayTime } from './clinical-form'
import { Badge, Empty, Modal, Table, Title } from './ui'
import { Action } from './outpatient'

type Shift = {
  id: string
  member: { user: Person }
  shiftName: string
  startAt: string
  endAt: string
  position: 'PRIMARY' | 'REVIEW'
  status: keyof typeof states
  duty?: keyof typeof duties
}
const states = {
  DRAFT: '草稿',
  PUBLISHED: '已发布',
  IN_PROGRESS: '进行中',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  EXCEPTION: '异常',
}
const duties = {
  WAITING: '待签到',
  ON_DUTY: '在岗',
  AWAY: '暂离',
  HANDOVER: '交班中',
  SIGNED_OUT: '已签退',
  ABSENT: '缺勤',
}
const roleName = (s: Shift) => (s.position === 'PRIMARY' ? '主岗' : '复核岗')
function hours(value: string) {
  const [start, end] = value.split('-')
  return start && end && start > end ? start + '–次日 ' + end : value || '时间待补充'
}
type Person = { login: string; name: string }
type WindowRow = {
  code: string | null
  location: string
  serviceType: string
  serviceHours: string
  scheduleEnabled: boolean
  schedules?: Shift[]
  id: string
  name: string
  version: number
  department: { code: string }
  staff: Person[]
  active: boolean
}
type WindowStaff = { department: { code: string }; user: Person }
function WindowEditor({
  row,
  staff,
  types,
  close,
}: {
  row: WindowRow | null
  staff: WindowStaff[]
  types: string[]
  close: () => void
}) {
  const { data } = useHospital()
  const save = useClinicalWrite()
  const departments = data.departments.filter((d) => d.active || d.id === row?.department.code)
  const [dept, setDept] = useState(row?.department.code ?? departments[0]?.id ?? '')
  const [active, setActive] = useState(row?.active ?? true)
  const [selected, select] = useState(row?.staff.map((s) => s.login) ?? [])
  const [term, search] = useState('')
  const [allDay, setAllDay] = useState(row?.serviceHours === '全天')
  const [start, setStart] = useState(
    row?.serviceHours.split('-')[0]?.includes(':') ? row.serviceHours.slice(0, 5) : '',
  )
  const [end, setEnd] = useState(row?.serviceHours.slice(6) ?? '')
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const people = staff.filter((s) => s.department.code === dept).map((s) => s.user)
  const logins = people.filter((p) => selected.includes(p.login)).map((p) => p.login)
  const removed = row?.staff.filter((p) => !logins.includes(p.login)) ?? []
  const visible = people.filter((p) => (p.name + p.login).includes(term.trim()))
  const canKeepHours = !!row && !row.serviceHours && !start && !end
  const canKeepLocation = !!row && !row.location
  const missing = active && !logins.length
  return (
    <Modal
      title={row ? '配置收费窗口' : '新增收费窗口'}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="handoff window-editor"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || missing) return
          const form = new FormData(e.currentTarget)
          const name = String(form.get('name') ?? '').trim()
          if (!canKeepHours && !allDay && start === end)
            return fail('起止时间不能相同，全天开放请勾选全天服务')
          if (!name) return fail('请填写窗口名称')
          setBusy(true)
          fail('')
          try {
            await save(
              '/outpatient/actions/window',
              'POST',
              {
                id: row?.id,
                expectedVersion: row?.version,
                name,
                dept,
                staff: logins,
                active,
                code: form.get('code'),
                location:
                  canKeepLocation && !form.get('location') ? undefined : form.get('location'),
                serviceType: form.get('serviceType'),
                serviceHours: allDay ? '全天' : canKeepHours ? undefined : start + '-' + end,
              },
              active ? '窗口已启用，已授权 ' + logins.length + ' 名收费员' : '窗口已停用',
            )
            close()
          } catch (e) {
            fail(e instanceof Error ? e.message : '窗口保存失败')
            setBusy(false)
          }
        }}
      >
        <div className="window-fields">
          <label>
            窗口编号
            <input
              required
              maxLength={24}
              placeholder="例如 CK-001"
              name="code"
              defaultValue={row?.code ?? ''}
              pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
              title="字母或数字开头，可含短横线和下划线"
              disabled={busy}
            />
          </label>
          <label>
            窗口名称
            <input required maxLength={50} name="name" defaultValue={row?.name} disabled={busy} />
          </label>
          <label>
            所属科室
            <select
              value={dept}
              disabled={busy}
              required
              onChange={(e) => {
                const id = e.target.value
                setDept(id)
                search('')
                select(row?.department.code === id ? row.staff.map((p) => p.login) : [])
                fail('')
              }}
            >
              {!departments.some((d) => d.id === dept) && (
                <option value="">请选择启用的科室</option>
              )}
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.active ? '' : '（已停用）'}
                </option>
              ))}
            </select>
          </label>
          <label>
            状态
            <select
              value={active ? '启用' : '停用'}
              disabled={busy}
              onChange={(e) => setActive(e.target.value === '启用')}
            >
              <option>启用</option>
              <option>停用</option>
            </select>
          </label>
          <label>
            窗口类型
            <select name="serviceType" defaultValue={row?.serviceType} disabled={busy}>
              {types.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            窗口位置
            <input
              name="location"
              required={!canKeepLocation}
              maxLength={80}
              defaultValue={row?.location}
              placeholder="例如 门诊一楼东侧"
              disabled={busy}
            />
          </label>
        </div>
        <fieldset disabled={busy}>
          <legend>服务时间</legend>
          <div className="row window-hours">
            {!allDay && (
              <>
                <input
                  aria-label="开始时间"
                  type="time"
                  required={!canKeepHours}
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
                至
                <input
                  aria-label="结束时间"
                  type="time"
                  required={!canKeepHours}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </>
            )}
            <label className="row">
              <input
                type="checkbox"
                checked={allDay}
                onChange={(e) => setAllDay(e.target.checked)}
              />
              全天服务
            </label>
          </div>
          {!allDay && start && end && end < start && <small>跨日服务，次日 {end} 结束</small>}
        </fieldset>
        <fieldset disabled={busy}>
          <legend>授权收费员（已选 {logins.length} 人）</legend>
          {people.length ? (
            <>
              <input
                aria-label="搜索收费员"
                placeholder="按姓名或工号查找"
                value={term}
                onChange={(e) => search(e.target.value)}
              />
              <div className="handoff-items">
                {!visible.length && <p>没有匹配的收费员</p>}
                {visible.map((p) => (
                  <label key={p.login}>
                    <input
                      type="checkbox"
                      checked={selected.includes(p.login)}
                      onChange={(e) => {
                        select(
                          e.target.checked
                            ? [...selected, p.login]
                            : selected.filter((id) => id !== p.login),
                        )
                        fail('')
                      }}
                    />
                    {p.name}（工号 {p.login}）
                  </label>
                ))}
              </div>
            </>
          ) : (
            <p className="summary">
              该科室暂无可选收费员。请先在「用户管理」中确认收费员账号已启用，并已在此科室任职。
            </p>
          )}
          {!!removed.length && (
            <p className="danger">
              保存后将解除以下授权：{removed.map((p) => p.name + '（' + p.login + '）').join('、')}
            </p>
          )}
          {missing && <p role="alert">启用窗口前请至少勾选一名收费员。暂不授权可先保存为停用。</p>}
          {!active && <p className="summary">停用期间，所选人员无法使用该窗口。</p>}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} className="secondary" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy || missing || !dept}>
            {busy ? '保存中…' : '保存窗口'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
function Schedule({ row, today, close }: { row: WindowRow; today: string; close: () => void }) {
  const { go } = useHospital()
  const [day, choose] = useState(today)
  const { value, error } = useQuery<Shift[]>(
    day ? '/outpatient/window-shifts?windowId=' + row.id + '&day=' + day : '',
    0,
    day === today ? 60000 : 0,
  )
  const move = (n: number) =>
    choose(new Date(Date.parse(day || today) + 86400000 * n).toISOString().slice(0, 10))
  return (
    <Modal title="收费窗口排班" close={close}>
      <div className="window-day">
        <p className="summary">
          <b>{row.name}</b> {row.location || '位置待补充'} · {hours(row.serviceHours)}
        </p>
        <div className="filters">
          <button className="link" onClick={() => move(-1)}>
            前一天
          </button>
          <input
            type="date"
            aria-label="排班日期"
            value={day}
            min="2000-01-01"
            max="2099-12-31"
            onChange={(e) => choose(e.target.value)}
          />
          <button className="link" onClick={() => move(1)}>
            后一天
          </button>
          <button className="link" onClick={() => choose(today)}>
            今天
          </button>
        </div>
        {!value?.length ? (
          <Empty text={error || (!day ? '请选择日期' : value ? '当日暂无排班' : '正在加载…')} />
        ) : (
          value.map((s) => (
            <div className="window-shift" key={s.id}>
              <div className="row between">
                <b>
                  {s.shiftName} · {roleName(s)}
                </b>
                <Badge value={s.duty === 'ABSENT' ? duties.ABSENT : states[s.status]} />
              </div>
              <div>
                {s.member.user.name}（{s.member.user.login}）
                {s.duty && ['PUBLISHED', 'IN_PROGRESS', 'EXCEPTION'].includes(s.status)
                  ? duties[s.duty]
                  : ''}
              </div>
              <small>
                {displayTime(s.startAt)} 至 {displayTime(s.endAt)}
              </small>
            </div>
          ))
        )}
        <button
          className="primary"
          disabled={!day}
          onClick={() => go('收费窗口排班/' + row.id + '/' + day)}
        >
          <CalendarDays />
          打开排班日历
        </button>
        {row.active && (
          <Action
            name={row.scheduleEnabled ? '关闭排班控制' : '启用排班控制'}
            path="windowControl"
            body={{
              id: row.id,
              scheduleEnabled: !row.scheduleEnabled,
              expectedVersion: row.version,
            }}
            description={
              row.scheduleEnabled
                ? '关闭后，已授权收费员可按原有窗口权限办理业务。'
                : '启用后，收费员须有有效排班并签到后才能办理业务。尚未具备排班和签到条件时，请保持关闭。'
            }
            done={close}
          />
        )}
      </div>
    </Modal>
  )
}
function Duty({ row }: { row: WindowRow }) {
  if (!row.active) return <>窗口已停用</>
  if (!row.schedules?.length) return <>当前无班次</>
  return (
    <div className="window-people">
      {row.schedules.map((s) => (
        <div key={s.id}>
          {s.member.user.name} · {roleName(s)}{' '}
          <Badge
            value={s.status === 'EXCEPTION' ? '异常' : s.duty ? duties[s.duty] : states[s.status]}
          />
        </div>
      ))}
    </div>
  )
}
export function WindowPage() {
  const { deptName, data } = useHospital()
  const canView = data.windowPermissions?.includes('在岗监管')
  const canSchedule = data.windowPermissions?.includes('收费窗口排班')
  const [revision, refresh] = useState(0)
  const [keyword, search] = useState('')
  const [dept, setDept] = useState('')
  const [state, filter] = useState('')
  const [schedule, show] = useState<WindowRow>()
  const [edit, set] = useState<WindowRow | null>()
  const { value, error } = useQuery<{
    list: WindowRow[]
    staff: WindowStaff[]
    serviceTypes: string[]
    today: string
    asOf: string
  }>('/outpatient/windows', revision, canView && edit === undefined && !schedule ? 60000 : 0)
  const filtered = value?.list.filter(
    (w) =>
      (!dept || w.department.code === dept) &&
      (!state || w.active === (state === '启用')) &&
      [
        w.name,
        w.code,
        w.location,
        w.serviceType,
        ...w.staff.flatMap((s) => [s.name, s.login]),
      ].some((v) => v?.toUpperCase().includes(keyword.trim().toUpperCase())),
  )
  const unassigned = value?.staff.filter(
    ({ user, department }) =>
      !value.list.some(
        (w) =>
          w.active &&
          w.department.code === department.code &&
          w.staff.some((p) => p.login === user.login),
      ),
  )
  return (
    <>
      <Title
        action={
          <button className="primary" disabled={!value} onClick={() => set(null)}>
            新增窗口
          </button>
        }
      >
        收费窗口
      </Title>
      <section className="panel">
        <div className="filters">
          <input
            aria-label="搜索窗口"
            placeholder="编号、名称、位置或收费员"
            value={keyword}
            onChange={(e) => search(e.target.value)}
          />
          <select aria-label="所属科室" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">全部科室</option>
            {data.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <select aria-label="窗口状态" value={state} onChange={(e) => filter(e.target.value)}>
            <option value="">全部状态</option>
            <option>启用</option>
            <option>停用</option>
          </select>
          <button className="secondary" onClick={() => refresh((n) => n + 1)}>
            <RefreshCw size={16} />
            刷新
          </button>
          {value && canView && <small>值班信息更新于 {displayTime(value.asOf).slice(11)}</small>}
        </div>
        {!!unassigned?.length && (
          <p className="summary">
            以下收费员尚未获得对应科室的窗口授权，请通过「配置授权」指定窗口。
            <br />
            {unassigned
              .map(
                ({ user, department }) =>
                  deptName(department.code) + ' · ' + user.name + '（' + user.login + '）',
              )
              .join('、')}
          </p>
        )}
        {filtered ? (
          <Table
            key={[keyword, dept, state].join('/')}
            columns={[
              '窗口名称 / 编号',
              '科室 / 位置',
              '类型 / 服务时间',
              '授权收费员',
              ...(canView ? ['当前值班'] : []),
              '状态',
              '操作',
            ]}
            rows={filtered.map((w) => ({
              id: w.id,
              cells: [
                <div key="name" className="window-cell">
                  <b>{w.name}</b>
                  <small>{w.code || '编号待补充'}</small>
                </div>,
                <div key="location" className="window-cell">
                  {deptName(w.department.code)}
                  <small>{w.location || '位置待补充'}</small>
                </div>,
                <div key="service" className="window-cell">
                  {w.serviceType}
                  <small>{hours(w.serviceHours)}</small>
                </div>,
                <div key="people" className="window-people">
                  {w.staff.length ? (
                    w.staff.map((p) => (
                      <div key={p.login}>
                        {p.name}（{p.login}）
                      </div>
                    ))
                  ) : (
                    <span className="danger">暂无授权</span>
                  )}
                </div>,
                ...(canView ? [<Duty row={w} key="duty" />] : []),
                <div key="status" className="window-cell">
                  <Badge value={w.active ? '启用' : '停用'} />
                  {w.scheduleEnabled && <small>排班控制中</small>}
                </div>,
                <div className="window-cell" key="actions">
                  <button className="link" onClick={() => set(w)}>
                    配置授权
                  </button>
                  {canSchedule && (
                    <button className="link" onClick={() => show(w)}>
                      <CalendarDays size={15} />
                      窗口排班
                    </button>
                  )}
                </div>,
              ],
            }))}
          />
        ) : (
          <Empty text={error || '正在加载…'} />
        )}
      </section>
      {value && edit !== undefined && (
        <WindowEditor
          row={edit}
          staff={value.staff}
          types={value.serviceTypes}
          close={() => set(undefined)}
        />
      )}
      {value && schedule && (
        <Schedule row={schedule} today={value.today} close={() => show(undefined)} />
      )}
    </>
  )
}
