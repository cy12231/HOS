'use client'
import { sessionEvents } from '../../features/session-events'
import { KnowledgeEntry } from '../../features/knowledge'
import { saveAttachment, type FileData } from '../../features/report-file'
import { flushSync } from 'react-dom'
import { useState, useEffect, useRef, type FormEvent } from 'react'
import {
  Activity,
  House,
  CalendarPlus,
  ClipboardList,
  Stethoscope,
  FileText,
  Pill,
  CreditCard,
  HeartPulse,
  Settings,
  X,
  Menu,
  PanelLeft,
  Bell,
  ChevronDown,
} from 'lucide-react'
import { ApiError, request, useSubmission } from '../../features/api'
import { Table, Modal, Title, Badge, Editor } from '../../features/ui'
import {
  Tabs,
  Booking,
  Registrations,
  upcomingTab,
  isUpcoming,
  Orders,
  Vouchers,
  Stats,
  Trend,
  when,
  dayOf,
  money,
  type Reg,
  type Slot,
  type ClinicDoctor,
  type Bill,
  type Receipt,
  type Person,
  type Act,
} from '../../features/portal'

const menus = [
  '就医首页',
  '预约挂号',
  '我的挂号',
  '就诊记录',
  '检查报告',
  '我的处方',
  '门诊缴费',
  '健康档案',
]
const icons = [
  House,
  CalendarPlus,
  ClipboardList,
  Stethoscope,
  FileText,
  Pill,
  CreditCard,
  HeartPulse,
]
const measures = [
  '收缩压（毫米汞柱）',
  '舒张压（毫米汞柱）',
  '血糖（毫摩尔/升）',
  '心率（次/分）',
  '体温（℃）',
  '体重（千克）',
]
type Visit = {
  number: string
  doctor: string
  dept: string
  time: string
  status: string
  record?: string
  reports: {
    name: string
    status: string
    time: string
    release?: string
    hasFile?: boolean
    unread: boolean
  }[]
  prescriptions: {
    id: string
    time: string
    status: string
    bill?: Bill
    medicines: { medicine: string; quantity: number; directions: string }[]
  }[]
}
type State = {
  knowledgeEnabled?: boolean
  section: string
  total?: number
  summaryCounts?: { due: number; pickup: number; unread: number }
  version: number
  csrf: string
  hospital: string
  notice: string
  patient: Person & { email?: string | null }
  profile: Record<string, string>
  notify: boolean
  readAt: string
  hold: number
  events: { time: string; kind: string; message: string }[]
  doctors: ClinicDoctor[]
  slots: Slot[]
  registrations: Reg[]
  history: Visit[]
  bills: Bill[]
  payments: Receipt[]
  readings: { source: string; time: string; details: Record<string, number> }[]
}
const logo = (
  <div className="logo">
    <span>
      <Activity strokeWidth={2.6} />
    </span>
    智慧医院
  </div>
)
function Code({
  previous = false,
  email = false,
  purpose,
}: {
  previous?: boolean
  email?: boolean
  purpose?: 'register' | 'reset' | 'email' | 'login'
}) {
  const [text, set] = useState('')
  const [pending, wait] = useState(false)
  const field = email ? 'email' : 'phone'
  return (
    <label>
      {previous ? '原' : ''}
      {email ? '邮箱' : '手机'}验证码
      <div className="row">
        <input
          required
          name={previous ? 'oldCode' : 'code'}
          maxLength={6}
          pattern="[0-9]{6}"
          inputMode="numeric"
          autoComplete="one-time-code"
        />
        <button
          className="link"
          type="button"
          disabled={pending}
          onClick={async (e) => {
            const input = e.currentTarget.form!.elements.namedItem(previous ? 'previous' : field)
            if (!(input instanceof HTMLInputElement) || !input.reportValidity()) return
            wait(true)
            try {
              set(
                (
                  await request<{ message: string }>('/patient/auth/code', undefined, 'POST', {
                    [field]: input.value.trim(),
                    purpose: !email && purpose === 'email' ? 'mobile' : purpose,
                  })
                ).message,
              )
            } catch (e) {
              set((e as Error).message)
            } finally {
              wait(false)
            }
          }}
        >
          {pending ? '发送中…' : '获取验证码'}
        </button>
      </div>
      <small role="status">{text}</small>
    </label>
  )
}
const password = (
  <>
    <label>
      新密码
      <input
        required
        type="password"
        name="password"
        minLength={6}
        maxLength={18}
        placeholder="6 至 18 位密码"
        autoComplete="new-password"
      />
    </label>
    <label>
      确认新密码
      <input required type="password" name="confirm" autoComplete="new-password" />
    </label>
  </>
)
function Login({ reload, message }: { reload: () => Promise<void>; message: string }) {
  const [mode, set] = useState('登录'),
    [email, setEmail] = useState(false),
    [codeLogin, setCodeLogin] = useState(false),
    [linkExisting, setLinkExisting] = useState(false),
    [busy, loading] = useState(false),
    [error, fail] = useState(''),
    [demo, show] = useState(false)
  useEffect(() => {
    void request<{ demo: boolean }>('/auth/mode')
      .then((r) => show(r.demo))
      .catch(() => {})
  }, [])
  return (
    <main className="login">
      <div className="login-photo" role="img" aria-label="医院大厅" />
      <form
        key={mode}
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy) return
          const b = Object.fromEntries(new FormData(e.currentTarget))
          loading(true)
          fail('')
          try {
            await request(
              '/patient/auth/' +
                (mode === '注册' ? 'register' : mode === '登录' ? 'login' : 'reset'),
              undefined,
              'POST',
              b,
            )
            await reload()
          } catch (e) {
            fail((e as Error).message)
          } finally {
            loading(false)
          }
        }}
      >
        {logo}
        <h1>患者{mode === '忘记密码' ? '密码重置' : mode}</h1>
        <div className="portal-tabs">
          <a href="/">职工登录</a>
          <strong>患者登录</strong>
        </div>
        {mode === '注册' && (
          <>
            <div className="summary">
              {linkExisting
                ? '请填写已有患者号和有效的激活凭证。'
                : '注册后自动生成患者号，已有就诊记录不会自动关联。'}{' '}
              <button
                className="link"
                type="button"
                disabled={busy}
                aria-expanded={linkExisting}
                onClick={() => {
                  setLinkExisting(!linkExisting)
                  fail('')
                }}
              >
                {linkExisting ? '返回直接注册' : '关联已有档案'}
              </button>
            </div>
            {linkExisting && (
              <>
                <label>
                  患者号
                  <input required name="number" />
                </label>
                <label>
                  激活凭证
                  <input required name="activation" autoComplete="off" />
                </label>
              </>
            )}
          </>
        )}
        <div className="patient-channel" role="group" aria-label="验证方式">
          {[false, true].map((isEmail) => (
            <button
              key={String(isEmail)}
              type="button"
              disabled={busy}
              aria-pressed={!codeLogin && email === isEmail}
              onClick={() => {
                setCodeLogin(false)
                setEmail(isEmail)
                fail('')
              }}
            >
              {isEmail ? (mode === '登录' ? '邮箱密码' : '邮箱') : '手机号'}
              {mode === '忘记密码' ? '找回' : mode}
            </button>
          ))}
          {mode === '登录' && (
            <button
              type="button"
              disabled={busy}
              aria-pressed={codeLogin}
              onClick={() => {
                setEmail(true)
                setCodeLogin(true)
                fail('')
              }}
            >
              邮箱验证码登录
            </button>
          )}
        </div>
        <label key={email ? 'email' : 'phone'}>
          {email ? '邮箱地址' : '手机号'}
          <input
            required
            name={email ? 'email' : 'phone'}
            type={email ? 'email' : 'tel'}
            maxLength={email ? 254 : 11}
            autoComplete={mode === '登录' ? 'username' : email ? 'email' : 'tel'}
            placeholder={email ? '请输入本人邮箱地址' : '请输入本人手机号'}
          />
        </label>
        {codeLogin ? (
          <Code email purpose="login" />
        ) : mode === '登录' ? (
          <label>
            密码
            <input
              required
              name="password"
              autoComplete="current-password"
              type="password"
              placeholder="请输入密码"
            />
          </label>
        ) : (
          <>
            <Code
              key={String(email)}
              email={email}
              purpose={mode === '注册' ? 'register' : 'reset'}
            />
            {password}
          </>
        )}
        {(error || message) && <p role="alert">{error || message}</p>}
        <button className="primary" disabled={busy}>
          {busy
            ? '正在提交…'
            : mode === '登录'
              ? '登录'
              : mode === '注册'
                ? linkExisting
                  ? '注册并关联'
                  : '注册并登录'
                : '重置密码并登录'}
        </button>
        <div className="row between">
          {['登录', '注册', '忘记密码']
            .filter((m) => m !== mode)
            .map((m) => (
              <button
                type="button"
                key={m}
                className="link"
                onClick={() => {
                  setLinkExisting(false)
                  setCodeLogin(false)
                  set(m)
                  fail('')
                }}
              >
                {m}
              </button>
            ))}
        </div>
        {demo && !email && <div className="hint">本地演示 · 13800001001 初始密码 123456</div>}
      </form>
    </main>
  )
}
export default function PatientPage() {
  const [s, set] = useState<State>(),
    [ready, loaded] = useState(false),
    [message, notice] = useState(''),
    [page, select] = useState(menus[0]!),
    [drawer, slide] = useState(false),
    [collapsed, fold] = useState(false),
    [tab, choose] = useState(''),
    [filter, search] = useState(''),
    [day, date] = useState(''),
    [dialog, popup] = useState(''),
    [focus, target] = useState(''),
    [detail, show] = useState({ name: '', id: '', text: '' })
  const submit = useSubmission()
  const channel = useRef<ReturnType<typeof sessionEvents> | null>(null)
  const identity = useRef('')
  const locked = useRef(false),
    generation = useRef(0)
  const route = useRef('home')
  const historyQuery = useRef({ page: 1, dept: '', day: '' })
  const [waiting, busy] = useState(false)
  function go(name: string, preset = '', fetchPage = true) {
    route.current =
      ['home', 'booking', 'registrations', 'history', 'reports', 'rx', 'payment', 'health'][
        menus.indexOf(name)
      ] ?? 'settings'
    historyQuery.current = { page: 1, dept: '', day: '' }
    if (fetchPage) void load()
    select(name)
    choose(preset)
    search('')
    date('')
    popup('')
    slide(false)
    target('')
    window.scrollTo(0, 0)
  }
  async function load() {
    const id = ++generation.current
    try {
      busy(true)
      const query = new URLSearchParams({ section: route.current })
      if (route.current === 'history') {
        const { page, dept, day } = historyQuery.current
        query.set('page', String(page))
        query.set('pageSize', '6')
        query.set('dept', dept)
        query.set('day', day)
      }
      const data = await request<State>('/patient/state?' + query.toString())
      if (id === generation.current) {
        if (identity.current !== data.csrf) {
          identity.current = data.csrf
          set(undefined)
          go('就医首页', '', data.section !== 'home')
          if (data.section !== 'home') return
          show({ name: '', id: '', text: '' })
        }
        set(data)
      }
    } catch (e) {
      if (id !== generation.current) return
      if (e instanceof ApiError && e.status === 401) {
        set(undefined)
        identity.current = ''
        show({ name: '', id: '', text: '' })
      }
      popup('')
      if (!(e instanceof ApiError && e.status === 401)) notice((e as Error).message)
    } finally {
      if (id === generation.current) {
        busy(false)
        loaded(true)
      }
    }
  }
  useEffect(() => {
    void load()
    const refresh = () => {
      if (!document.hidden) {
        popup('')
        void load()
      }
    }
    const bus = sessionEvents('hos-patient', () => {
      generation.current++
      identity.current = ''
      set(undefined)
      show({ name: '', id: '', text: '' })
      go('就医首页')
    })
    channel.current = bus
    document.addEventListener('visibilitychange', refresh)
    return () => {
      generation.current++
      channel.current = null
      bus.close()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  useEffect(() => {
    document.title = page + ' · 智慧医院'
  }, [page])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => notice(''), 4500)
    return () => clearTimeout(timer)
  }, [message])
  if (!ready) return <main className="empty">正在加载患者服务…</main>
  if (!s)
    return (
      <Login
        reload={async () => {
          channel.current?.postMessage('login')
          await load()
        }}
        message={message}
      />
    )
  const { patient: p, history, profile, registrations, readings } = s
  const send = <T,>(action: string, b: object) => submit<T>('/patient/' + action, s, b)
  const act: Act = async (action, b, success) => {
    if (locked.current) return false
    locked.current = true
    try {
      const r = await send<{ ticket?: string }>(action, b)
      if (identity.current !== s.csrf) return false
      if (['password', 'mobile', 'email', 'logout'].includes(action)) {
        channel.current?.postMessage('logout')
        identity.current = ''
        generation.current++
        set(undefined)
        go('就医首页', '', false)
        show({ name: '', id: '', text: '' })
      } else if (action !== 'print') {
        popup('')
        if (action === 'book') go('我的挂号')
        else if (action === 'pay') go('门诊缴费', '电子票据')
        else await load()
      }
      if (success) notice(success + (r.ticket ? ' · ' + r.ticket : ''))
      return true
    } catch (e) {
      notice((e as Error).message)
      if (e instanceof ApiError && [401, 409].includes(e.status)) await load()
      return false
    } finally {
      locked.current = false
    }
  }
  const reports = history.flatMap((v) => v.reports.map((r) => ({ ...r, visit: v }))),
    rx = history.flatMap((v) => v.prescriptions.map((r) => ({ ...r, visit: v })))
  const pending = s.bills.filter((b) => b.status === '待缴费'),
    upcoming = registrations
      .filter(isUpcoming)
      .sort((a, b) => (a.slot.day + a.slot.start).localeCompare(b.slot.day + b.slot.start))
  const events = (s.notify ? s.events : []).filter(
    (e) => !profile.提醒 || profile.提醒 === '全部' || profile.提醒.includes(e.kind),
  )
  const avatar = profile.头像
  async function file(id: string) {
    try {
      saveAttachment(await send<FileData>('attachment', { id }))
    } catch (e) {
      notice((e as Error).message)
      await load()
    }
  }
  async function report(id: string, name: string, mode = '查看') {
    try {
      const r = await send<{ text: string; version: number; publishedAt: string }>('report', { id })
      const body =
        name === '电子病历'
          ? Object.entries(JSON.parse(r.text))
              .map(([k, v]) => k + ' ' + v)
              .join('\n')
          : r.text
      const text = name + ' · 第 ' + r.version + ' 版\n' + when(r.publishedAt) + '\n\n' + body
      if (mode === '下载') {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
        a.download = '就诊报告.txt'
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 1000)
        await load()
        return
      }
      flushSync(() => {
        show({ id, name, text })
        popup('发布详情')
      })
      if (mode === '打印') window.print()
      await load()
    } catch (e) {
      popup('')
      notice((e as Error).message)
      await load()
    }
  }
  function visits(list: Visit[]) {
    return (
      <Table
        key={filter + day}
        remote={
          page === '就诊记录'
            ? {
                page: historyQuery.current.page,
                total: s?.total ?? 0,
                turn: (n) => {
                  historyQuery.current.page = n
                  void load()
                },
              }
            : undefined
        }
        columns={['就诊号', '就诊日期', '科室 / 医生', '状态', '操作']}
        rows={list.map((v) => ({
          id: v.number,
          cells: [
            v.number,
            when(v.time),
            v.dept + ' · ' + v.doctor,
            <Badge value={v.status} />,
            <button className="link" onClick={() => popup(v.number)}>
              查看详情
            </button>,
          ],
        }))}
      />
    )
  }
  const visit = history.find((v) => v.number === dialog)
  const metric = tab || '血压',
    keys = metric === '血压' ? measures.slice(0, 2) : measures.filter((m) => m.startsWith(metric))
  const points = readings
    .filter(
      (r) =>
        (!filter || r.source === filter) &&
        (!day || dayOf(r.time) >= day) &&
        keys.some((k) => r.details[k] != null),
    )
    .slice(0, 7)
    .reverse()
  const settings = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    void act(
      dialog === '修改密码' ? 'password' : dialog === '换绑邮箱' ? 'email' : 'mobile',
      Object.fromEntries(new FormData(e.currentTarget)),
      '已更新，请重新登录',
    )
  }
  const close = () => popup('')
  return (
    <div className={'shell' + (collapsed ? ' collapsed' : '') + (drawer ? ' drawer' : '')}>
      {drawer && <button className="shade" aria-label="关闭菜单" onClick={() => slide(false)} />}
      <aside>
        {logo}
        <button className="close-nav icon" aria-label="关闭菜单" onClick={() => slide(false)}>
          <X />
        </button>
        <nav>
          {menus.map((m, i) => {
            const Icon = icons[i]!
            return (
              <button
                key={m}
                title={m}
                aria-current={m === page ? 'page' : undefined}
                onClick={() => go(m)}
              >
                <Icon />
                <span>{m}</span>
              </button>
            )
          })}
        </nav>
        <button title="个人设置" className="side-setting" onClick={() => go('个人设置')}>
          <Settings />
          <span>个人设置</span>
        </button>
      </aside>
      <section className="workspace">
        <header className="topbar">
          <button
            className="icon"
            aria-label="切换导航"
            onClick={() =>
              matchMedia('(max-width: 880px)').matches ? slide(!drawer) : fold(!collapsed)
            }
          >
            <PanelLeft className="desktop" />
            <Menu className="mobile" />
          </button>
          <i />
          <div className="org">
            {s.hospital}
            <span>/</span>患者服务
          </div>
          <KnowledgeEntry
            key={p.number}
            who={{
              name: p.name || '患者',
              role: '患者',
              patient: true,
              version: s.version,
              csrf: s.csrf,
            }}
          />
          <button
            className="icon bell"
            title="就医提醒"
            onClick={() => {
              popup('就医提醒')
              void send('read', {})
                .then(load)
                .catch((e) => notice(e.message))
            }}
          >
            <Bell />
            {s.notify && events.some((x) => !s.readAt || x.time > s.readAt) && <b />}
          </button>
          <i />
          <button className="account" onClick={() => go('个人设置')}>
            <span className="portrait initials">
              {avatar && avatar !== '姓名' ? avatar : p.name.slice(-2)}
            </span>
            <span>
              {p.name}
              <small>患者</small>
            </span>
            <ChevronDown size={16} />
          </button>
        </header>
        <main className="content portal" key={page}>
          <Title
            action={
              <button className="secondary" onClick={() => void load()}>
                刷新
              </button>
            }
          >
            {page}
          </Title>
          {p.age === null && ['就医首页', '预约挂号', '个人设置'].includes(page) && (
            <div className="summary">
              患者号 {p.number} · 请在就诊前填写姓名、性别和出生日期。{' '}
              <button className="link" onClick={() => popup('完善基本信息')}>
                完善基本信息
              </button>
            </div>
          )}
          {waiting && <p role="status">正在加载…</p>}
          {!waiting && s.section !== route.current && (
            <button className="secondary" onClick={() => void load()}>
              加载失败，重新加载
            </button>
          )}
          {s.section === route.current && (
            <>
              {page === '就医首页' && (
                <>
                  <Stats
                    items={[
                      ['待就诊', upcoming.length + ' 次', () => go('我的挂号', upcomingTab)],
                      ['待缴费用', money(s.summaryCounts?.due ?? 0), () => go('门诊缴费')],
                      [
                        '新出报告',
                        (s.summaryCounts?.unread ?? 0) + ' 份',
                        () => go('检查报告', '未读报告'),
                      ],
                      [
                        '待取药',
                        (s.summaryCounts?.pickup ?? 0) + ' 张',
                        () => go('我的处方', '待取药'),
                      ],
                    ]}
                  />
                  <div className="portal-columns">
                    <section className="panel">
                      <h2>近期就诊安排</h2>
                      {upcoming.length ? (
                        upcoming.slice(0, 3).map(({ slot: v, ...r }) => (
                          <button className="portal-item" key={r.id} onClick={() => go('我的挂号')}>
                            <span className="row between">
                              <b>
                                {v.dept} · {v.doctor}
                              </b>
                              <Badge value={r.status} />
                            </span>
                            <small>
                              {v.day} {v.start} – {v.end} {v.location} · {v.room}{' '}
                              {r.queueNo && r.queueNo + ' 号'}
                            </small>
                          </button>
                        ))
                      ) : (
                        <p className="summary">暂无近期就诊安排，可前往预约挂号选择出诊时段。</p>
                      )}
                    </section>
                    <section className="panel">
                      <h2>快捷服务</h2>
                      <div className="portal-grid">
                        {[1, 4, 6, 5].map((i) => {
                          const Icon = icons[i]!
                          return (
                            <button className="secondary" key={i} onClick={() => go(menus[i]!)}>
                              <Icon />
                              {menus[i]}
                            </button>
                          )
                        })}
                      </div>
                    </section>
                  </div>
                  <section className="panel">
                    <h2>最近就诊记录</h2>
                    {visits(history.slice(0, 3))}
                  </section>
                  <div className="portal-columns">
                    <section className="panel">
                      <h2>医院公告</h2>
                      {s.notice || '暂无公告'}
                    </section>
                    <section className="panel">
                      <h2>就医提醒</h2>
                      {events[0]?.message ?? '暂无提醒'}
                    </section>
                  </div>
                </>
              )}
              {page === '预约挂号' && (
                <section className="panel">
                  <Booking
                    doctors={s.doctors}
                    slots={s.slots}
                    act={act}
                    patient={p}
                    hold={s.hold}
                  />
                </section>
              )}
              {page === '我的挂号' && (
                <section className="panel">
                  <Registrations
                    initialTab={tab}
                    list={registrations}
                    act={act}
                    pay={(n) => {
                      go('门诊缴费')
                      target(n)
                    }}
                  />
                </section>
              )}
              {page === '就诊记录' && (
                <section className="panel">
                  <div className="filters">
                    <input type="date" value={day} onChange={(e) => date(e.target.value)} />
                    <input
                      placeholder="筛选就诊科室"
                      value={filter}
                      onChange={(e) => search(e.target.value)}
                    />
                    <button
                      className="primary"
                      disabled={waiting}
                      onClick={() => {
                        historyQuery.current = { day, dept: filter, page: 1 }
                        void load()
                      }}
                    >
                      查询
                    </button>
                    <button className="secondary" onClick={() => go('就诊记录')}>
                      重置
                    </button>
                  </div>
                  {visits(history)}
                </section>
              )}
              {page === '检查报告' && (
                <section className="panel">
                  <Tabs
                    names={['全部报告', '检验报告', '检查报告', '未读报告']}
                    value={tab || '全部报告'}
                    onChange={choose}
                  />
                  <Table
                    key={tab}
                    columns={['项目', '申请时间', '科室 / 医生', '状态', '操作']}
                    rows={reports
                      .filter(
                        (r) =>
                          !tab ||
                          tab === '全部报告' ||
                          (tab === '未读报告' ? r.unread : r.name.startsWith(tab.slice(0, 2))),
                      )
                      .map((r, i) => ({
                        id: String(i),
                        cells: [
                          r.name,
                          when(r.time),
                          r.visit.dept + ' · ' + r.visit.doctor,
                          <Badge value={r.status} />,
                          r.release ? (
                            <>
                              <button
                                className="link"
                                onClick={() => void report(r.release!, r.name)}
                              >
                                {r.unread ? '新报告' : '查看报告'}
                              </button>
                              {r.hasFile && (
                                <button className="link" onClick={() => void file(r.release!)}>
                                  下载附件
                                </button>
                              )}
                            </>
                          ) : (
                            '尚未发布'
                          ),
                        ],
                      }))}
                  />
                </section>
              )}
              {page === '我的处方' && (
                <section className="panel">
                  <Tabs
                    names={['全部处方', '待缴费', '待取药', '已取药', '已作废']}
                    value={tab || '全部处方'}
                    onChange={choose}
                  />
                  {rx
                    .filter((x) => !tab || tab === '全部处方' || tab === x.status)
                    .map((r) => (
                      <article className="portal-item" key={r.id}>
                        <b>
                          {r.visit.dept} · {r.visit.doctor} {when(r.time)}{' '}
                          <Badge value={r.status} />
                        </b>
                        <small>
                          处方编号 {r.id} · 就诊号 {r.visit.number}
                        </small>
                        {r.medicines.map((m, i) => (
                          <p key={i}>
                            {m.medicine} × {m.quantity} {m.directions}{' '}
                            {r.bill?.lines[i] &&
                              money(r.bill.lines[i]!.price) + '/ ' + r.bill.lines[i]!.unit}
                          </p>
                        ))}
                        {r.bill && (
                          <b>
                            合计 {money(r.bill.amount)} · {r.bill.status}
                          </b>
                        )}
                        {r.status === '待取药' && <p>请到门诊药房核验取药</p>}
                      </article>
                    ))}
                  {!rx.some((x) => !tab || tab === '全部处方' || x.status === tab) && (
                    <p>暂无相关处方</p>
                  )}
                </section>
              )}
              {page === '门诊缴费' && (
                <section className="panel">
                  <Tabs
                    names={['待缴费用', '缴费记录', '电子票据']}
                    value={tab || '待缴费用'}
                    onChange={choose}
                  />
                  {!tab || tab === '待缴费用' ? (
                    <Orders list={pending} act={act} refresh={load} focus={focus} />
                  ) : (
                    <>
                      <Vouchers
                        key={tab}
                        list={s.payments}
                        act={act}
                        tickets={tab === '电子票据'}
                        hospital={s.hospital}
                      />
                      {s.bills
                        .filter((b) => b.status.includes('退款'))
                        .map((b) => (
                          <p key={b.id}>
                            {b.number} · {b.status}{' '}
                            {b.refunds.map((r) => r.status + ' ' + money(r.amount)).join('，')}
                          </p>
                        ))}
                    </>
                  )}
                </section>
              )}
              {page === '健康档案' && (
                <>
                  <section className="panel">
                    <div className="row between">
                      <h2>本人健康信息</h2>
                      <button className="link" onClick={() => popup('补充资料')}>
                        补充资料
                      </button>
                    </div>
                    <div className="portal-grid">
                      {['身高', '体重', '血型', '过敏史', '既往病史', '慢性病史', '紧急联系人'].map(
                        (k) => (
                          <p key={k}>
                            {k} {profile[k] || '未填写'}
                          </p>
                        ),
                      )}
                    </div>
                  </section>
                  <section className="panel">
                    <div className="row between">
                      <h2>生命体征趋势</h2>
                      <button className="primary" onClick={() => popup('自测记录')}>
                        新增自测
                      </button>
                    </div>
                    <Tabs
                      names={['血压', '血糖', '心率', '体温', '体重']}
                      value={metric}
                      onChange={choose}
                    />
                    <div className="filters">
                      <select value={filter} onChange={(e) => search(e.target.value)}>
                        <option value="">全部来源</option>
                        <option>医护录入</option>
                        <option>本人填写</option>
                      </select>
                      <input
                        aria-label="起始日期"
                        type="date"
                        value={day}
                        onChange={(e) => date(e.target.value)}
                      />
                    </div>
                    <Trend
                      labels={points.map((r) => dayOf(r.time).slice(5))}
                      series={keys.map((k) => ({
                        name: k,
                        values: points.map((r) => r.details[k] ?? null),
                      }))}
                    />
                    <Table
                      columns={['采集时间', '来源', '记录值']}
                      rows={points
                        .slice()
                        .reverse()
                        .map((r, i) => ({
                          id: String(i),
                          cells: [
                            when(r.time),
                            r.source,
                            keys.map((k) => k + ' ' + (r.details[k] ?? '—')).join(' · '),
                          ],
                        }))}
                    />
                  </section>
                </>
              )}
              {page === '个人设置' && (
                <section className="panel">
                  <h2>
                    {p.name} · {p.number}
                  </h2>
                  <p>{p.email ? '登录邮箱 ' + p.email : '登录手机 ' + p.phone}</p>
                  <p>
                    身份信息 {p.sex} {p.birthDate || '未登记出生日期'} {p.document || '未登记证件'}
                  </p>
                  {p.age !== null && (
                    <p className="summary">如需更正身份信息，请携带本人证件到院核验。</p>
                  )}
                  <div className="filters">
                    {['头像与提醒', '修改密码', p.email ? '换绑邮箱' : '换绑手机'].map((m) => (
                      <button className="secondary" key={m} onClick={() => popup(m)}>
                        {m}
                      </button>
                    ))}
                    <button className="link danger" onClick={() => void act('logout', {})}>
                      退出登录
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </main>
      </section>
      {dialog === '就医提醒' && (
        <Modal title={dialog} close={close}>
          {events.length
            ? events.map((e, i) => (
                <button
                  className="portal-item"
                  key={i}
                  onClick={() =>
                    go(
                      e.kind === '挂号'
                        ? '我的挂号'
                        : e.kind === '报告'
                          ? '检查报告'
                          : e.kind === '取药'
                            ? '我的处方'
                            : '门诊缴费',
                    )
                  }
                >
                  {e.message}
                  <small>{when(e.time)}</small>
                </button>
              ))
            : '暂无提醒'}
        </Modal>
      )}
      {visit && (
        <Modal title="就诊详情" close={close}>
          <p>
            {visit.number} · {visit.dept} · {visit.doctor}
          </p>
          <p>
            {when(visit.time)} {visit.status}
          </p>
          {visit.record ? (
            <button className="link" onClick={() => void report(visit.record!, '电子病历')}>
              查看已发布病历
            </button>
          ) : (
            '暂无已发布病历'
          )}
          {visit.reports.map((r, i) => (
            <p key={i}>
              {r.name} · {r.status}{' '}
              {r.release && (
                <button className="link" onClick={() => void report(r.release!, r.name)}>
                  查看
                </button>
              )}
            </p>
          ))}
          {visit.prescriptions.map((r) => (
            <p key={r.id}>
              {r.status} · {r.medicines.map((m) => m.medicine + ' ' + m.directions).join('、')}
            </p>
          ))}
        </Modal>
      )}
      {dialog === '发布详情' && (
        <Modal title={detail.name} close={close}>
          <section className="portal-print" style={{ whiteSpace: 'pre-wrap' }}>
            {detail.text}
          </section>
          <footer>
            {['下载', '打印'].map((m) => (
              <button
                className="secondary"
                key={m}
                onClick={() => void report(detail.id, detail.name, m)}
              >
                {m}
              </button>
            ))}
          </footer>
        </Modal>
      )}
      {['修改密码', '换绑手机', '换绑邮箱'].includes(dialog) && (
        <Modal title={dialog} close={close}>
          <form className="portal-form" onSubmit={settings}>
            <label>
              原密码
              <input name="old" type="password" required />
            </label>
            {dialog === '修改密码' ? (
              password
            ) : (
              <>
                <label>
                  {p.email ? '原邮箱' : '原手机号'}
                  <input required name="previous" type={p.email ? 'email' : 'tel'} />
                </label>
                <Code previous email={!!p.email} purpose="email" />
                <label>
                  {p.email ? '新邮箱' : '新手机号'}
                  <input
                    name={p.email ? 'email' : 'phone'}
                    type={p.email ? 'email' : 'tel'}
                    required
                  />
                </label>
                <Code email={!!p.email} purpose="email" />
              </>
            )}
            <button className="primary">确认更新</button>
          </form>
        </Modal>
      )}
      {dialog === '完善基本信息' && (
        <Editor
          title={dialog}
          close={close}
          description="请核对本人信息，保存后如需更正须到院核验。"
          fields={[
            { name: 'name', label: '姓名' },
            { name: 'sex', label: '性别', options: ['未知', '男', '女'] },
            { name: 'birthDate', label: '出生日期', type: 'date' },
          ]}
          submit={async (b) => {
            if (!(await act('identity', b, '基本信息已保存'))) return '未保存，请核对信息'
          }}
        />
      )}
      {['自测记录', '补充资料', '头像与提醒'].includes(dialog) && (
        <Editor
          title={dialog}
          close={close}
          fields={
            dialog === '头像与提醒'
              ? [
                  { name: '头像', value: avatar, options: ['姓名', '春', '夏', '秋', '冬'] },
                  {
                    name: '提醒',
                    value: s.notify ? profile.提醒 : '关闭',
                    options: ['全部', '挂号', '缴费及退费', '报告', '取药', '关闭'],
                  },
                ]
              : (dialog === '自测记录'
                  ? measures
                  : ['身高', '体重', '血型', '过敏史', '既往病史', '慢性病史', '紧急联系人']
                ).map((name) => ({ name, optional: true, value: profile[name] }))
          }
          submit={async (b) => {
            if (
              !(await (dialog === '自测记录'
                ? act('reading', b, '已记录')
                : act(
                    'profile',
                    {
                      profile: { ...profile, ...b },
                      notify: b.提醒 ? b.提醒 !== '关闭' : s.notify,
                    },
                    '已保存',
                  )))
            )
              return '未保存，请核对信息'
          }}
        />
      )}
      {message && (
        <div className="toast" role="status">
          {message}
        </div>
      )}
    </div>
  )
}
