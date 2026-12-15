import { useState } from 'react'
import {
  ArrowRight,
  CalendarDays,
  HeartPulse,
  Plus,
  Stethoscope,
  Users,
  UsersRound,
} from 'lucide-react'
import { periods, uid, today, useHospital, type Shift, type Patient } from './model'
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
import { Personnel } from './admin'

function Trend({ days, count }: { days: number; count: number }) {
  const [active, setActive] = useState<number | null>(null)
  const history = [3, 5, 4, 6, 5, 7, count].slice(-days)
  const points = history.map((value, i) => {
    const d = new Date()
    d.setDate(d.getDate() - days + 1 + i)
    return { label: d.getMonth() + 1 + '/' + d.getDate(), value }
  })
  const max = Math.max(10, Math.ceil(Math.max(...points.map((p) => p.value)) / 5) * 5)
  const x = (i: number) => 5 + (i * 90) / (days - 1)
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
          <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#03b7a0" stopOpacity=".26" />
            <stop offset="100%" stopColor="#03b7a0" stopOpacity=".015" />
          </linearGradient>
        </defs>
        <polygon points={'5,94 ' + coordinates + ' 95,94'} fill="url(#fill)" />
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
          key={p.label}
          className={'point ' + (active === i ? 'highlight' : '')}
          onMouseEnter={() => setActive(i)}
          style={{ top: y(p.value) + '%', left: x(i) + '%' }}
        >
          <span>{p.value}</span>
        </div>
      ))}
      {points.map((p, i) => (
        <span key={i} className="tick" style={{ left: x(i) + '%' }}>
          {p.label}
        </span>
      ))}
    </div>
  )
}

function Schedule({ compact = false }: { compact?: boolean }) {
  const { data, staff, user, commit, person, go, allowed } = useHospital()
  const [day, setDay] = useState(today)
  const [edit, setEdit] = useState<Shift | 'new' | null>(null)
  const current = edit === 'new' ? null : edit
  const shifts = data.shifts.filter((s) => s.dept === user.dept && s.day === day)
  const members = staff.filter((s) => s.active && ['医生', '护士'].includes(s.role))
  const [remove, setRemove] = useState<Shift | null>(null)
  if (compact)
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
              <span>共 {people.length} 人</span>
            </div>
          )
        })}
      </section>
    )
  return (
    <>
      <Title
        action={
          <button className="primary" onClick={() => setEdit('new')}>
            <Plus />
            新增排班
          </button>
        }
      >
        科室排班
      </Title>
      <section className="panel">
        <div className="filters">
          <input
            aria-label="排班日期"
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value || today())}
          />
          <button className="secondary" onClick={() => setDay(today())}>
            今天
          </button>
        </div>
        <Table
          key={day}
          columns={['人员姓名', '岗位', '排班日期', '班次', '操作']}
          rows={shifts.map((s) => ({
            id: s.id,
            cells: [
              person(s.staff),
              members.find((m) => m.id === s.staff)?.role,
              s.day,
              <Badge key="period" value={s.period} />,
              <div className="row" key="actions">
                <button className="link" onClick={() => setEdit(s)}>
                  调整
                </button>
                <button className="link danger" onClick={() => setRemove(s)}>
                  移除
                </button>
              </div>,
            ],
          }))}
        />
      </section>
      {edit && (
        <Editor
          title={current ? '调整排班' : '新增排班'}
          close={() => setEdit(null)}
          fields={[
            {
              name: '人员',
              options: members.map((u) => ({ label: u.name + ' · ' + u.role, value: u.id })),
              value: current?.staff,
            },
            { name: '日期', type: 'date', value: current?.day ?? day },
            { name: '班次', options: periods, value: current?.period },
          ]}
          submit={(f) => {
            if (
              data.shifts.some(
                (s) => s.id !== current?.id && s.day === f.日期 && s.staff === f.人员,
              )
            )
              return '该人员当日已有排班，请调整现有班次'
            const next = {
              id: current?.id ?? uid(),
              day: f.日期!,
              staff: f.人员!,
              period: f.班次!,
              dept: user.dept,
            }
            commit({ shifts: [next, ...data.shifts.filter((s) => s.id !== next.id)] }, '排班已保存')
            setDay(next.day)
          }}
        />
      )}
      {remove && (
        <Modal title="移除排班" close={() => setRemove(null)}>
          确定移除{person(remove.staff)}在 {remove.day} 的{remove.period}安排吗？
          <footer>
            <button className="secondary" onClick={() => setRemove(null)}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => {
                commit({ shifts: data.shifts.filter((s) => s.id !== remove.id) }, '排班已移除')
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

export function Patients() {
  const { page, patients, person, user, entries, allowed } = useHospital()
  const [keyword, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [detail, setDetail] = useState<Patient | null>(null)
  const visible = patients.filter(
    (p) =>
      (p.name + p.id).includes(keyword.trim()) &&
      (!status || (p.seen ? '已接诊' : '候诊中') === status),
  )
  const supervision = page === '业务监管'
  return (
    <>
      <Title>{page}</Title>
      <section className="panel">
        <div className="filters">
          <SearchBox value={keyword} onChange={setQuery} placeholder="搜索姓名或就诊号" />
          <Filter value={status} set={setStatus} label="全部状态" items={['候诊中', '已接诊']} />
        </div>
        <Table
          key={keyword + status}
          columns={[
            '患者姓名',
            '就诊号',
            '性别',
            '年龄',
            '医生',
            '接诊状态',
            supervision ? '待执行医嘱' : '操作',
          ]}
          rows={visible.map((p) => ({
            id: p.id,
            cells: [
              p.name,
              p.id,
              p.sex,
              p.age + ' 岁',
              person(p.doctor),
              <Badge key="status" value={p.seen ? '已接诊' : '候诊中'} />,
              supervision ? (
                entries.filter(
                  (e) => e.patient === p.id && e.kind === '医嘱' && e.status === '待执行',
                ).length
              ) : (
                <button key="view" className="link" onClick={() => setDetail(p)}>
                  查看详情
                </button>
              ),
            ],
          }))}
        />
      </section>
      {detail && (
        <Modal title="患者信息" close={() => setDetail(null)}>
          <div className="summary">
            {detail.name} {detail.sex} {detail.age} 岁 就诊号 {detail.id}
          </div>
          <p>接诊医生 {person(detail.doctor)}</p>
          <p>就诊时间 {detail.time}</p>
          {user.role === '医生' && allowed('电子病历') && (
            <>
              <h3>就诊记录</h3>
              {detail.seen ? (
                Object.entries(detail.record).map(([key, value]) => (
                  <p key={key}>
                    {key} {value || '未填写'}
                  </p>
                ))
              ) : (
                <Empty text="尚未提交病历" />
              )}
            </>
          )}
        </Modal>
      )}
    </>
  )
}

export default function Department() {
  const { page, staff, data, patients, allowed, user } = useHospital()
  const [days, setDays] = useState(7)
  if (page === '科室人员') return <Personnel local />
  if (page === '科室排班') return <Schedule />
  if (page === '科室患者' || page === '业务监管') return <Patients />
  const doctors = staff.filter((u) => u.active && u.role === '医生')
  const onDuty = staff.filter(
    (u) =>
      u.active &&
      data.shifts.some((s) => s.staff === u.id && s.day === today() && s.dept === user.dept),
  )
  const seen = patients.filter((p) => p.seen).length
  const overview = page === '科室概览'
  return (
    <>
      <Title
        action={
          overview ? (
            <div className="date">
              <CalendarDays size={18} />
              {new Date().toLocaleDateString('zh-CN', {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              })}
            </div>
          ) : (
            <select
              aria-label="统计周期"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <option value={7}>近七日</option>
              <option value={5}>近五日</option>
              <option value={3}>近三日</option>
            </select>
          )
        }
      >
        {page}
      </Title>
      <Metrics
        items={[
          ['今日接诊', seen, Stethoscope, 'aqua'],
          ['候诊人数', patients.length - seen, UsersRound, 'blue'],
          ['在岗医生', onDuty.filter((u) => u.role === '医生').length, Users, 'green'],
          ['在岗护士', onDuty.filter((u) => u.role === '护士').length, HeartPulse, 'orange'],
        ]}
      />
      <div className={overview && allowed('科室排班') ? 'split' : 'single'}>
        <section className="panel">
          <h2>{days === 7 ? '近七日' : days === 5 ? '近五日' : '近三日'}接诊趋势</h2>
          <Trend days={days} count={seen} />
        </section>
        {overview && allowed('科室排班') && <Schedule compact />}
      </div>
      <section className="panel">
        <h2>医生接诊情况</h2>
        <Table
          columns={['医生姓名', '接诊人数', '候诊人数', '工作状态']}
          limit={6}
          rows={doctors.map((doc) => {
            const visits = patients.filter((p) => p.doctor === doc.id)
            const waiting = visits.filter((p) => !p.seen).length
            return {
              id: doc.id,
              cells: [
                <Person key="name" user={doc} />,
                visits.length - waiting,
                waiting,
                <Badge key="state" value={waiting ? '接诊中' : '休息中'} />,
              ],
            }
          })}
        />
      </section>
    </>
  )
}
