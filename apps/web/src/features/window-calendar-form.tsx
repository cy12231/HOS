import { useState } from 'react'
import { shiftDay } from './model'
import { localTime, useClinicalWrite } from './clinical-form'
import { Modal, Editor, Badge, Empty } from './ui'

export type Person = { login: string; name: string }
export type Desk = {
  id: string
  name: string
  code: string | null
  location: string
  serviceHours: string
  active: boolean
  department: { code: string; name: string; active: boolean }
  staff?: Person[]
}
export const states = {
  DRAFT: '草稿',
  PUBLISHED: '已发布',
  IN_PROGRESS: '进行中',
  COMPLETED: '已完成',
  EXCEPTION: '异常',
  CANCELLED: '已取消',
}
export const duties = {
  WAITING: '待签到',
  ON_DUTY: '在岗',
  AWAY: '暂离',
  HANDOVER: '交班中',
  SIGNED_OUT: '已签退',
  ABSENT: '缺勤',
}
export type Shift = {
  id: string
  version: number
  cashier: Person
  windowId: string
  position: 'PRIMARY' | 'REVIEW'
  shiftName: string
  status: keyof typeof states
  duty?: keyof typeof duties
  requestPending?: boolean
  startAt: string
  endAt: string
  remark?: string
}
type Template = {
  id: string
  version: number
  name: string
  startMinute: number
  endMinute: number
  active: boolean
}
export type CalendarData = { windows: Desk[]; templates: Template[]; rows: Shift[]; today: string }
export const role = (s: Shift) => (s.position === 'PRIMARY' ? '主岗' : '复核岗')
export const startDay = (s: Shift) => localTime(s.startAt).slice(0, 10)
export function span(s: Shift) {
  const start = localTime(s.startAt),
    end = localTime(s.endAt)
  return (
    start.slice(11) + '–' + (start.slice(0, 10) !== end.slice(0, 10) ? '次日 ' : '') + end.slice(11)
  )
}
const time = (m: number) =>
  String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
export const ref = (s: Shift) => ({ id: s.id, expectedVersion: s.version })
export const path = '/outpatient/actions/'

export function Templates({ items, close }: { items: Template[]; close: () => void }) {
  const [item, set] = useState<Template | null>()
  const save = useClinicalWrite()
  if (item !== undefined)
    return (
      <Editor
        title={item ? '编辑班次模板' : '新增班次模板'}
        close={() => set(undefined)}
        description="结束早于开始表示跨日。保存后只影响新选用模板的排班，已有排班保留原时间。"
        fields={[
          { name: '名称', value: item?.name },
          { name: '开始时间', type: 'time', value: item ? time(item.startMinute) : '08:00' },
          { name: '结束时间', type: 'time', value: item ? time(item.endMinute) : '12:00' },
          {
            name: '状态',
            options: ['启用', '停用'],
            value: item?.active === false ? '停用' : '启用',
          },
        ]}
        submit={async (f) => {
          if (f.开始时间 === f.结束时间) return '起止时间不能相同'
          await save(
            path + 'shiftTemplate',
            'POST',
            {
              id: item?.id,
              expectedVersion: item?.version,
              name: f.名称,
              start: f.开始时间,
              end: f.结束时间,
              active: f.状态 === '启用',
            },
            '班次模板已保存',
          )
        }}
      />
    )
  return (
    <Modal title="班次设置" close={close}>
      {!items.length && <Empty text="暂无模板，排班时也可自定义时段" />}
      {items.map((t) => (
        <div className="window-shift" key={t.id}>
          <div className="row between">
            <b>{t.name}</b>
            <Badge value={t.active ? '启用' : '停用'} />
            <button className="link" onClick={() => set(t)}>
              编辑
            </button>
          </div>
          <span>
            {time(t.startMinute)} 至 {t.endMinute < t.startMinute ? '次日 ' : ''}
            {time(t.endMinute)}
          </span>
        </div>
      ))}
      <footer>
        <button className="primary" onClick={() => set(null)}>
          新增班次模板
        </button>
      </footer>
    </Modal>
  )
}

export type Draft = { day: string; windowId: string; item?: Shift; login?: string }
export function DraftDialog({
  data,
  initial,
  close,
  done,
}: {
  data: CalendarData
  initial: Draft
  close: () => void
  done: (day: string) => void
}) {
  const save = useClinicalWrite()
  const item = initial.item
  const desks = data.windows.filter((w) => w.active && w.department.active)
  const [id, setId] = useState(initial.windowId || desks[0]?.id || '')
  const desk = desks.find((w) => w.id === id)
  const [login, select] = useState(item?.cashier.login ?? initial.login ?? '')
  const [day, choose] = useState(initial.day)
  const [until, endOn] = useState(initial.day)
  const [tpl, setTpl] = useState('')
  const template = data.templates.find((t) => t.id === tpl)
  const [name, setName] = useState(item?.shiftName ?? '')
  const [start, setStart] = useState(item ? localTime(item.startAt).slice(11) : '08:00')
  const [end, setEnd] = useState(item ? localTime(item.endAt).slice(11) : '12:00')
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const count = (Date.parse(until) - Date.parse(day)) / 86400000 + 1
  const ok =
    day &&
    until &&
    count >= 1 &&
    count <= 31 &&
    start !== end &&
    desk?.staff?.some((p) => p.login === login)
  return (
    <Modal
      title={item ? '编辑排班草稿' : '新增窗口排班'}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="handoff window-editor"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!ok || busy) return
          const form = new FormData(e.currentTarget)
          const payload = {
            ...(item ? ref(item) : {}),
            windowId: id,
            login,
            days: Array.from({ length: count }, (_, i) => shiftDay(day, i)),
            ...(template
              ? { templateId: template.id, templateVersion: template.version }
              : { name, start, end }),
            remark: form.get('remark'),
            position: form.get('position'),
          }
          setBusy(true)
          fail('')
          try {
            await save(path + 'shiftDraft', 'POST', payload, '已保存 ' + count + ' 条排班草稿')
            done(day)
          } catch (e) {
            fail(e instanceof Error ? e.message : '排班保存失败')
            setBusy(false)
          }
        }}
      >
        <label>
          收费窗口
          <select
            required
            value={id}
            onChange={(e) => {
              setId(e.target.value)
              select('')
              fail('')
            }}
          >
            <option value="">请选择窗口</option>
            {desks.map((w) => (
              <option key={w.id} value={w.id}>
                {w.department.name} · {w.name} {w.code}
              </option>
            ))}
          </select>
        </label>
        {desk && (
          <small>
            {desk.location || '位置待补充'} · 服务时间 {desk.serviceHours || '待补充'}
          </small>
        )}
        {!desks.length && <p className="summary">请先在「收费窗口」启用窗口并授权收费员。</p>}
        <div className="window-fields">
          <label>
            收费员
            <select required value={login} onChange={(e) => select(e.target.value)}>
              <option value="">请选择授权人员</option>
              {desk?.staff?.map((p) => (
                <option key={p.login} value={p.login}>
                  {p.name}（{p.login}）
                </option>
              ))}
            </select>
          </label>
          <label>
            岗位
            <select name="position" defaultValue={item?.position}>
              <option value="PRIMARY">主岗</option>
              <option value="REVIEW">复核岗</option>
            </select>
          </label>
          <label>
            排班日期
            <input
              required
              type="date"
              min={data.today}
              value={day}
              onChange={(e) => {
                choose(e.target.value)
                endOn(e.target.value)
              }}
            />
          </label>
          {!item && (
            <label>
              重复至（含当天）
              <input
                required
                type="date"
                min={day}
                max={day ? shiftDay(day, 30) : undefined}
                value={until}
                onChange={(e) => endOn(e.target.value)}
              />
            </label>
          )}
          <label>
            班次模板
            <select
              value={tpl}
              onChange={(e) => {
                setTpl(e.target.value)
                const t = data.templates.find((t) => t.id === e.target.value)
                if (t) {
                  setName(t.name)
                  setStart(time(t.startMinute))
                  setEnd(time(t.endMinute))
                }
              }}
            >
              <option value="">自定义时段</option>
              {data.templates
                .filter((t) => t.active)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · {time(t.startMinute)}–{time(t.endMinute)}
                  </option>
                ))}
            </select>
          </label>
          <label>
            班次名称
            <input
              required
              readOnly={!!template}
              maxLength={30}
              value={name}
              placeholder="例如 早班"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            开始时间
            <input
              required
              type="time"
              value={start}
              readOnly={!!template}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            结束时间{end < start ? '（次日）' : ''}
            <input
              required
              type="time"
              value={end}
              readOnly={!!template}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
        <label>
          备注（选填）
          <input name="remark" maxLength={160} defaultValue={item?.remark} />
        </label>
        {desk && !desk.staff?.length && <p role="alert">该窗口没有可选收费员，请核对授权。</p>}
        {start === end && <p role="alert">起止时间不能相同</p>}
        {(count > 31 || count < 1) && <p role="alert">请在开始日期起 31 天内选择结束日期</p>}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary" disabled={!ok || busy}>
            {busy ? '保存中…' : count > 1 ? '保存 ' + count + ' 条草稿' : '保存草稿'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
