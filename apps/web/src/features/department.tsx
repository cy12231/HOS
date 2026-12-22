import { useState, useId } from 'react'
import {
  ArrowRight,
  CalendarDays,
  HeartPulse,
  Plus,
  Stethoscope,
  Users,
  UsersRound,
} from 'lucide-react'
import {
  periods,
  shiftDay,
  useHospital,
  type Shift,
  type Patient,
  type User,
  type Department as Dept,
} from './model'
import {
  Avatar,
  Badge,
  Editor,
  Empty,
  Filter,
  Metrics,
  Modal,
  Person,
  SearchBox,
  Table,
  Title,
} from './ui'
import { useList, useQuery } from './api'

import { Action } from './outpatient'
import { Triage } from './triage'
import Slots from './slots'
type Member = User & {
  intro: string
  triage: boolean
  examAllowed: boolean
  validFrom: string
  validUntil: string
  enabled: boolean
}
function Personnel() {
  const { user, save, data } = useHospital()
  const [keyword, search] = useState(''),
    [role, setRole] = useState(''),
    [status, setStatus] = useState('')
  const [edit, setEdit] = useState<Member | null>(null)
  const path = '/departments/' + user.dept + '/staff'
  const { rows, error, remote, loading } = useList<Member>(path, { keyword, role, status })
  return (
    <>
      <Title>科室人员</Title>
      <section className="panel">
        <div className="filters">
          <SearchBox value={keyword} onChange={search} placeholder="搜索姓名或工号" />
          <Filter label="全部岗位" items={['医生', '护士']} value={role} set={setRole} />
          <Filter label="全部任职状态" items={['启用', '停用']} value={status} set={setStatus} />
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : loading ? (
          <Empty text="正在查询…" />
        ) : (
          <Table
            remote={remote}
            columns={['姓名', '工号', '岗位', '任职期限', '任职状态', '操作']}
            rows={rows.map((u) => ({
              id: u.id,
              cells: [
                <Person key="user" user={u} />,
                u.id,
                u.role,
                u.validFrom + ' 至 ' + (u.validUntil || '长期'),
                !u.enabled
                  ? '账号停用'
                  : !u.active
                    ? '停用'
                    : u.validFrom > data.businessDay
                      ? '待生效'
                      : u.validUntil && u.validUntil < data.businessDay
                        ? '已到期'
                        : '启用',
                <div key="edit" className="row">
                  <button className="link" onClick={() => setEdit(u)}>
                    调整任职
                  </button>
                  <Action
                    name={u.role === '医生' ? '出诊资料' : '护理授权'}
                    path="qualify"
                    description={u.name + ' · ' + u.id}
                    body={{ login: u.id, expectedVersion: u.version }}
                    fields={
                      u.role === '医生'
                        ? [
                            {
                              name: 'intro',
                              label: '出诊简介',
                              type: 'textarea',
                              value: u.intro,
                              optional: true,
                            },
                          ]
                        : [
                            {
                              name: 'triage',
                              label: '患者报到及候诊管理',
                              options: ['关闭', '开启'],
                              value: u.triage ? '开启' : '关闭',
                            },
                            {
                              name: 'examAllowed',
                              label: '检查执行',
                              options: ['关闭', '开启'],
                              value: u.examAllowed ? '开启' : '关闭',
                            },
                          ]
                    }
                  />
                </div>,
              ],
            }))}
          />
        )}
      </section>
      {edit && (
        <Editor
          title={'调整任职 · ' + edit.name}
          close={() => setEdit(null)}
          fields={[
            { name: '任职状态', options: ['启用', '停用'], value: edit.active ? '启用' : '停用' },
            { name: '开始日期', type: 'date', value: edit.validFrom },
            {
              name: '结束日期',
              label: '结束日期（留空为长期）',
              type: 'date',
              value: edit.validUntil,
              optional: true,
            },
          ]}
          submit={(f) =>
            save(
              path + '/' + edit.id,
              'PUT',
              {
                expectedVersion: edit.version,
                active: f.任职状态 === '启用',
                validFrom: f.开始日期,
                validUntil: f.结束日期,
              },
              '任职信息已保存',
            )
          }
        />
      )}
    </>
  )
}

type Report = {
  to: string
  shifts: Record<string, number> | null
  bookings: number
  remaining: number
  registered: number
  usage: number | null
  absent: number
  bookingTrend: { day: string; count: number }[]
  total: number
  seen: number
  waiting: number
  patients: number
  trend: { day: string; count: number }[]
  doctors: { id: string; name: string; seen: number; waiting: number }[]
}
function Trend({ trend }: { trend: Report['trend'] }) {
  const [active, setActive] = useState<number | null>(null)
  const gradient = useId()
  const days = trend.length
  const points = trend.map((p) => ({ label: p.day.slice(5).replace('-', '/'), value: p.count }))
  const max = Math.max(10, Math.ceil(Math.max(...points.map((p) => p.value)) / 5) * 5)
  const x = (i: number) => (days === 1 ? 50 : 5 + (i * 90) / (days - 1))
  const y = (v: number) => 94 - (v / max) * 85
  const coordinates = points.map((p, i) => x(i) + ',' + y(p.value)).join(' ')
  return (
    <div className="chart" onMouseLeave={() => setActive(null)}>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div className="gridline" key={i} style={{ top: y((i * max) / 5) + '%' }}>
          <span>{(i * max) / 5}</span>
        </div>
      ))}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#03b7a0" stopOpacity=".26" />
            <stop offset="100%" stopColor="#03b7a0" stopOpacity=".015" />
          </linearGradient>
        </defs>
        <polygon points={'5,94 ' + coordinates + ' 95,94'} fill={'url(#' + gradient + ')'} />
        <polyline
          points={coordinates}
          fill="none"
          stroke="#04ab99"
          strokeWidth="3"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {points.map((p, i) => (
        <div
          key={i}
          className={'point ' + (active === i ? 'highlight' : '')}
          onMouseEnter={() => setActive(i)}
          style={{ top: y(p.value) + '%', left: x(i) + '%' }}
        >
          <span>{p.value}</span>
        </div>
      ))}
      {points.map(
        (p, i) =>
          i % Math.ceil(days / 7) === 0 && (
            <span key={i} className="tick" style={{ left: x(i) + '%' }}>
              {p.label}
            </span>
          ),
      )}
    </div>
  )
}

export function Schedule({
  compactDay,
  department,
  initialStaff = '',
}: {
  compactDay?: string
  department?: Dept
  initialStaff?: string
}) {
  const { staff, save, go, allowed, notify, data } = useHospital()
  const path = department
    ? '/departments/' + encodeURIComponent(department.id) + '/schedules'
    : '/schedules'
  const [chosenDay, setDay] = useState(() => (department?.active ? '' : data.businessDay))
  const day = compactDay ?? chosenDay
  const readOnly = department?.active === false
  const [edit, setEdit] = useState<Shift | 'new' | null>(null)
  const current = edit === 'new' ? null : edit
  const [selected, setSelected] = useState(initialStaff)
  const {
    value,
    error,
    loading,
    rows: shifts,
    remote,
  } = useList<
    Shift,
    { choices: { value: string; label: string }[]; counts: Record<string, number> }
  >(path, day ? { day, staff: selected } : { range: 'upcoming', staff: selected })
  const members = staff.filter((s) => s.active && ['医生', '护士'].includes(s.role))
  const [remove, setRemove] = useState<Shift | null>(null)
  if (compactDay && error) return <p role="alert">{error}</p>
  if (compactDay)
    return (
      <section className="panel roster">
        <div className="row between">
          <h2>今日排班</h2>
          {allowed('科室排班') && (
            <button className="link" onClick={() => go('科室排班')}>
              查看排班
              <ArrowRight size={16} />
            </button>
          )}
        </div>
        {periods.map((period) => {
          const people = members.filter((u) =>
            shifts.some((s) => s.period === period && s.staff === u.id),
          )
          return (
            <div className="shift" key={period}>
              <Badge value={period} />
              <div className="faces">
                {people.slice(0, 4).map((u) => (
                  <span title={u.name} key={u.id}>
                    <Avatar user={u} />
                  </span>
                ))}
              </div>
              <span>共 {value?.counts[period] ?? 0} 人</span>
            </div>
          )
        })}
      </section>
    )
  return (
    <>
      <Title
        action={
          <div className="row">
            {initialStaff && allowed('用户管理') ? (
              <button className="secondary" onClick={() => go('用户管理')}>
                返回用户管理
              </button>
            ) : (
              department &&
              allowed('科室管理') && (
                <button className="secondary" onClick={() => go('科室管理')}>
                  返回科室管理
                </button>
              )
            )}
            {!readOnly && (
              <button
                className="primary"
                disabled={!value?.choices.length}
                onClick={() => setEdit('new')}
              >
                <Plus />
                新增排班
              </button>
            )}
          </div>
        }
      >
        科室排班
      </Title>
      <section className="panel">
        <div className="filters">
          {department && (
            <select
              aria-label="排班科室"
              value={department.id}
              onChange={(e) => go('科室排班/' + e.target.value)}
            >
              {data.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.active ? '' : '（已停用）'}
                </option>
              ))}
            </select>
          )}
          {department && (
            <button
              className={day ? 'secondary' : 'primary'}
              aria-pressed={!day}
              onClick={() => {
                setDay('')
                setSelected('')
              }}
            >
              今日及以后
            </button>
          )}
          <input
            aria-label="排班日期"
            type="date"
            value={day}
            onChange={(e) => {
              setDay(e.target.value || (department ? '' : data.businessDay))
              setSelected('')
            }}
          />
          <Filter
            label="全部人员"
            items={value?.choices ?? []}
            value={selected}
            set={setSelected}
          />
          <button
            className="secondary"
            onClick={() => {
              setDay(data.businessDay)
              setSelected('')
            }}
          >
            今天
          </button>
        </div>
        {readOnly && <p className="summary">该科室已停用，可按日期查看历史排班。</p>}
        {department && !readOnly && !day && !selected && value && (
          <p className="summary">
            {department.name}今天及以后
            {value.total
              ? '有 ' + value.total + ' 条排班。如需停用科室，请先移除这些排班。'
              : '暂无排班。'}
          </p>
        )}
        {department && !readOnly && value && !value.choices.length && (
          <p className="summary">当前范围没有可排班的医生或护士，请检查科室任职。</p>
        )}
        {error ? (
          <p role="alert">{error}</p>
        ) : loading ? (
          <Empty text="正在读取排班…" />
        ) : (
          <Table
            key={day}
            remote={remote}
            columns={['人员姓名', '岗位', '排班日期', '班次', '操作']}
            rows={shifts.map((s) => ({
              id: s.id,
              cells: [
                s.name,
                s.role,
                s.day,
                <Badge key="period" value={s.period} />,
                readOnly ? (
                  '只读'
                ) : (
                  <div className="row" key="actions">
                    <button className="link" onClick={() => setEdit(s)}>
                      调整
                    </button>
                    <button className="link danger" onClick={() => setRemove(s)}>
                      移除
                    </button>
                  </div>
                ),
              ],
            }))}
          />
        )}
      </section>
      {edit && (
        <Editor
          title={(current ? '调整排班' : '新增排班') + (department ? ' · ' + department.name : '')}
          close={() => setEdit(null)}
          fields={[
            {
              name: '人员',
              options: value?.choices ?? [],
              value: current?.staff,
            },
            { name: '日期', type: 'date', value: current?.day ?? (day || data.businessDay) },
            { name: '班次', options: periods, value: current?.period },
          ]}
          submit={async (f) => {
            await save(
              current ? path + '/' + current.id : path,
              current ? 'PATCH' : 'POST',
              { day: f.日期, period: f.班次, staff: f.人员, expectedVersion: current?.version },
              '排班已保存',
            )
            setSelected('')
            if (day || f.日期! < data.businessDay) setDay(f.日期!)
          }}
        />
      )}
      {remove && (
        <Modal title="移除排班" close={() => setRemove(null)}>
          确定移除{department?.name}
          {remove.name}在 {remove.day} 的{remove.period}安排吗？
          <footer>
            <button className="secondary" onClick={() => setRemove(null)}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => {
                void save(
                  path + '/' + remove.id,
                  'DELETE',
                  { expectedVersion: remove.version },
                  '排班已移除',
                ).catch((e) => notify(e.message))
                setRemove(null)
              }}
            >
              确认移除
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}

function PatientDetail({ visit, close }: { visit: Patient; close: () => void }) {
  const { value, error } = useQuery<Patient>('/encounters/' + visit.id)
  const {
    rows,
    remote,
    error: historyError,
  } = useList<Patient>('/patients/' + visit.patientNo + '/encounters', {})
  return (
    <Modal title="患者信息" close={close}>
      {error ? (
        <p role="alert">{error}</p>
      ) : value ? (
        <>
          <div className="summary">
            {value.name} · {value.sex} · {value.age === null ? '年龄未填' : value.age + ' 岁'} ·
            患者号 {value.patientNo}
          </div>
          <p>
            本次就诊 {value.id} · {value.doctorName} · {value.care}
          </p>
          <h3>授权范围内的就诊历史</h3>
          {historyError ? (
            <p role="alert">{historyError}</p>
          ) : (
            <Table
              remote={remote}
              columns={['日期', '就诊号', '医生', '进度']}
              rows={rows.map((p) => ({
                id: p.id,
                cells: [p.day, p.id, p.doctorName, p.seen ? '已接诊' : '候诊中'],
              }))}
            />
          )}
        </>
      ) : (
        <Empty text="正在读取患者信息…" />
      )}
    </Modal>
  )
}
export function Patients() {
  const { page } = useHospital()
  const [keyword, search] = useState(''),
    [status, setStatus] = useState('')
  const [from, setFrom] = useState(''),
    [to, setTo] = useState('')
  const [detail, setDetail] = useState<Patient | null>(null)
  const { staff, data } = useHospital()
  const nursing = page === '护理工作台' || page === '护理患者'
  const supervision = page === '业务监管'
  const { rows, remote, error, loading } = useList<Patient>('/patients', {
    keyword,
    status,
    ...(supervision ? { view: 'supervision' } : {}),
    ...(from || to ? { from: from || to, to: to || from } : {}),
  })
  return (
    <>
      <Title>{page === '患者档案' ? '患者管理' : page}</Title>
      {page === '科室患者' && <Triage embedded />}
      <section className="panel">
        <div className="filters">
          <SearchBox value={keyword} onChange={search} placeholder="姓名、患者号或就诊号" />
          <Filter value={status} set={setStatus} label="全部状态" items={['候诊中', '已接诊']} />
          <input
            type="date"
            aria-label="开始日期"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          至
          <input
            type="date"
            aria-label="结束日期"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <button
            className="secondary"
            onClick={() => {
              setFrom(data.businessDay)
              setTo(data.businessDay)
            }}
          >
            今天
          </button>
          <button
            className="secondary"
            onClick={() => {
              setFrom('')
              setTo('')
              search('')
              setStatus('')
            }}
          >
            重置
          </button>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : loading ? (
          <Empty text="正在查询…" />
        ) : (
          <Table
            remote={remote}
            columns={[
              '患者姓名',
              '患者号',
              '就诊号',
              '就诊时间',
              '医生',
              '接诊进度',
              ...(supervision ? ['检查与处方'] : []),
              ...(nursing ? ['挂号费'] : []),
              ...(nursing ? ['护理进度'] : []),
              supervision ? '护理进度' : '操作',
            ]}
            rows={rows.map((p) => ({
              id: p.id,
              cells: [
                p.name,
                p.patientNo,
                p.id,
                p.day + ' ' + p.time,
                p.doctorName,
                <Badge
                  key="state"
                  value={
                    p.finishedAt ? '已完成' : p.seen ? '已接诊' : p.calledAt ? '已叫号' : '候诊中'
                  }
                />,
                ...(supervision ? [p.progress || '—'] : []),
                ...(nursing ? [p.payment || '未关联'] : []),
                ...(nursing ? [<Badge key="progress" value={p.care} />] : []),
                supervision ? (
                  <Badge key="care" value={p.care} />
                ) : (
                  <div key="detail" className="row">
                    {page === '科室患者' && p.care === '待分配' && !p.finishedAt && (
                      <Action
                        name="指派护士"
                        path="/outpatient/assign"
                        body={{ number: p.id }}
                        description={p.name + ' · ' + p.id}
                        fields={[
                          {
                            name: 'login',
                            label: '责任护士',
                            options: staff
                              .filter((s) => s.role === '护士')
                              .map((s) => ({ value: s.id, label: s.name + ' · ' + s.id })),
                          },
                        ]}
                      />
                    )}
                    <button className="link" onClick={() => setDetail(p)}>
                      查看详情
                    </button>
                  </div>
                ),
              ],
            }))}
          />
        )}
      </section>
      {detail && <PatientDetail visit={detail} close={() => setDetail(null)} />}
    </>
  )
}

function Overview() {
  const { page, data, user, allowed } = useHospital()
  const overview = page === '科室概览'
  const [from, start] = useState(() => shiftDay(data.businessDay, -6)),
    [to, end] = useState(() => data.businessDay)
  const { value, error } = useQuery<Report>(
    overview
      ? '/reports/department?view=overview'
      : '/reports/department?from=' + from + '&to=' + to,
  )
  const dept = data.departments.find((d) => d.id === user.dept)
  return (
    <>
      <Title
        action={
          overview ? (
            <div className="date">
              <CalendarDays size={18} />
              {value?.to ?? data.businessDay}
            </div>
          ) : undefined
        }
      >
        {page}
      </Title>
      {overview ? (
        <div className="filters">
          {dept?.name} · {dept?.location}
        </div>
      ) : (
        <div className="filters">
          <input
            type="date"
            aria-label="统计开始日期"
            value={from}
            onChange={(e) => start(e.target.value)}
          />
          至
          <input
            type="date"
            aria-label="统计结束日期"
            value={to}
            onChange={(e) => end(e.target.value)}
          />
          {[1, 7, 30].map((n) => (
            <button
              key={n}
              className="secondary"
              onClick={() => {
                start(shiftDay(data.businessDay, 1 - n))
                end(data.businessDay)
              }}
            >
              {n === 1 ? '今天' : '近' + n + '日'}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <p role="alert">{error}</p>
      ) : !value ? (
        <Empty text="正在汇总…" />
      ) : (
        <>
          <Metrics
            items={[
              [
                overview ? '今日挂号人数' : '挂号次数',
                overview ? value.bookings : value.registered,
                Stethoscope,
                'aqua',
              ],
              ['剩余号源', value.remaining, UsersRound, 'blue'],
              ['已接诊次数', value.seen, Users, 'green'],
              ['候诊次数', value.waiting, HeartPulse, 'orange'],
            ]}
          />
          <section className="panel">
            <div className="row between">
              <h2>{overview ? '近七日' : '所选时段'}挂号趋势（次）</h2>
              <span>
                号源利用率 {value.usage}% 爽约率 {value.absent}%
              </span>
            </div>
            {value.shifts && (
              <p className="check-row">
                {overview ? '今日' : '所选时段'}排班人次{' '}
                {['早班', '中班', '晚班'].map((k) => k + ' ' + (value.shifts?.[k] ?? 0)).join(' ')}{' '}
                就诊患者 {value.patients} 人（去重）
              </p>
            )}
            <Trend trend={value.bookingTrend} />
          </section>
          <div className={overview && allowed('科室排班') ? 'split' : 'single'}>
            <section className="panel">
              <h2>{overview ? '近七日' : '所选时段'}接诊趋势（次）</h2>
              <Trend trend={value.trend} />
            </section>
            {overview && allowed('科室排班') && <Schedule compactDay={value.to} />}
          </div>
          <section className="panel">
            <h2>{overview ? '今日' : ''}医生接诊情况</h2>
            <Table
              columns={['医生姓名', '就诊次数', '已接诊次数', '候诊次数']}
              rows={value.doctors.map((d) => ({
                id: d.id,
                cells: [d.name, d.seen + d.waiting, d.seen, d.waiting],
              }))}
            />
          </section>
        </>
      )}
    </>
  )
}
export default function Department() {
  const { page } = useHospital()
  if (page === '门诊出诊' || page === '号源管理') return <Slots />
  if (page === '科室人员') return <Personnel />
  if (page === '科室排班') return <Schedule />
  if (page === '科室患者' || page === '业务监管') return <Patients />
  return <Overview />
}
