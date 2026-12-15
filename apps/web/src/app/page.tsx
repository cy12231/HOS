'use client'

import { useEffect, useRef, useState } from 'react'
import {
  needsPasswordUpgrade,
  passwordError,
  passwordRange,
  validPassword,
} from '../../../../packages/contracts/password.cjs'
import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  FileClock,
  FileHeart,
  FileText,
  FolderHeart,
  HeartPulse,
  Hospital,
  IdCard,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Microscope,
  Monitor,
  Network,
  PanelLeft,
  Pill,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
  UserCog,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Context, today, type Data, type Patient, type Result } from '../features/model'
import { ApiError, request } from '../features/api'
import { Avatar, Modal, Editor } from '../features/ui'
import Admin from '../features/admin'
import Department from '../features/department'
import Doctor from '../features/doctor'
import Nursing from '../features/nursing'
import MonitorPage from '../features/monitor'

const icons: Record<string, LucideIcon> = {
  系统概览: LayoutDashboard,
  医院管理: Hospital,
  科室管理: Network,
  用户管理: UserCog,
  角色权限: ShieldCheck,
  系统参数: SlidersHorizontal,
  操作日志: FileClock,
  运行监控: Monitor,
  科室概览: ChartNoAxesCombined,
  科室人员: Users,
  科室排班: CalendarDays,
  科室患者: IdCard,
  业务监管: ShieldCheck,
  运营统计: BarChart3,
  接诊工作台: Stethoscope,
  患者档案: FolderHeart,
  电子病历: FileHeart,
  医嘱管理: ClipboardList,
  检查检验: Microscope,
  处方管理: Pill,
  护理工作台: LayoutDashboard,
  医嘱执行: ClipboardCheck,
  护理任务: ListChecks,
  生命体征: HeartPulse,
  护理记录: FileText,
  交接班: Users,
}

function Logo() {
  return (
    <div className="logo">
      <span>
        <Activity strokeWidth={2.6} />
      </span>
      智慧医院
    </div>
  )
}

function Login({ onLogin, message }: { onLogin: () => Promise<void>; message: string }) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const upgrade = needsPasswordUpgrade(password)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [demo, setDemo] = useState<boolean | null>(null)
  useEffect(() => {
    request<{ demo: boolean }>('/auth/mode')
      .then((v) => setDemo(v.demo))
      .catch(() => setError('后台服务暂不可用'))
  }, [])
  return (
    <main className="login">
      <div className="login-photo" role="img" aria-label="医院大厅" />
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy) return
          const form = new FormData(e.currentTarget)
          const newPassword = upgrade ? form.get('newPassword') : undefined
          if (!validPassword(upgrade ? newPassword : password)) return setError(passwordError)
          if (upgrade && newPassword !== form.get('confirmPassword'))
            return setError('两次输入的新密码不一致')
          setBusy(true)
          setError('')
          try {
            await request('/auth/login', undefined, 'POST', {
              login: login.trim(),
              password,
              newPassword,
            })
            await onLogin()
          } catch (e) {
            setError(e instanceof ApiError ? e.message : '登录失败，请检查服务连接')
          } finally {
            setBusy(false)
          }
        }}
      >
        <Logo />
        <h1>登录工作台</h1>
        <label>
          工号
          <input
            required
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            autoComplete="username"
            placeholder="请输入工号"
          />
        </label>
        <label>
          密码
          <input
            required
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            placeholder={'请输入 ' + passwordRange + '密码'}
          />
        </label>
        {upgrade && (
          <>
            <p className="summary">
              原密码超过 18 位。请设置新密码，验证原密码成功后会更新密码并登录。
            </p>
            <label>
              新密码
              <input
                required
                type="password"
                name="newPassword"
                autoComplete="new-password"
                placeholder={'请输入 ' + passwordRange + '新密码'}
              />
            </label>
            <label>
              确认新密码
              <input
                required
                type="password"
                name="confirmPassword"
                autoComplete="new-password"
                placeholder="请再次输入新密码"
              />
            </label>
          </>
        )}
        {(error || message) && <p role="alert">{error || message}</p>}
        <button disabled={busy} className="primary">
          {busy ? '登录中…' : upgrade ? '更新密码并登录' : '登录'}
        </button>
        {demo === false && process.env.NODE_ENV === 'development' && (
          <div className="hint">
            本地 PostgreSQL · 初始工号 10001 或 10023，首次密码见 .env 中的 HOS_SEED_PASSWORD
          </div>
        )}
        {demo && (
          <>
            <div className="hint">本地演示 · 仅供模拟数据测试</div>
            <div className="login-roles">
              {Object.entries({
                '10001': '超级管理员',
                '10023': '心内科主任',
                '10032': '呼吸内科主任',
                '10021': '跨科医生',
                '10022': '护士',
              }).map(([id, title]) => (
                <button
                  type="button"
                  key={id}
                  className={login === id ? 'picked' : ''}
                  onClick={() => {
                    setLogin(id)
                    setPassword('123456')
                    setError('')
                  }}
                >
                  {title}
                </button>
              ))}
            </div>
          </>
        )}
      </form>
    </main>
  )
}

function pageFromHash() {
  try {
    return decodeURIComponent(location.hash.slice(1))
  } catch {
    return ''
  }
}

export default function Home() {
  const [data, setData] = useState<Data | null>(null)
  const [message, setMessage] = useState('')
  const [ready, setReady] = useState(false)
  const generation = useRef(0)
  const channel = useRef<BroadcastChannel | null>(null)
  async function reload() {
    const id = ++generation.current
    try {
      const next = await request<Data>('/me')
      next.patients = []
      next.entries = []
      if (['医生', '护士'].includes(next.user.role)) {
        let page = 1
        let total = 0
        do {
          const list = await request<Result<Patient>>(
            '/patients?view=queue&from=' +
              today() +
              '&to=' +
              today() +
              '&pageSize=100&page=' +
              page,
            next,
          )
          next.patients.push(
            ...list.items.map((p) => ({
              ...p,
              record: { 主诉: '', 现病史: '', 既往史: '', 过敏史: '', 诊断: '' },
            })),
          )
          total = list.total
          if (!list.items.length) break
          page++
        } while (next.patients.length < total)
      }
      if (next.demo && next.user.role === '护士') {
        next.entries = next.patients.flatMap((p, i) => {
          const entry = { patient: p.id, time: p.time, author: next.user.id }
          const task = {
            ...entry,
            id: 'task-' + p.id,
            kind: '护理任务',
            content: '护理评估',
            status: p.care === '已完成' ? '已完成' : '待执行',
          }
          return i < 2
            ? [
                task,
                {
                  ...entry,
                  id: 'order-' + p.id,
                  kind: '医嘱',
                  author: p.doctor,
                  content: '记录生命体征',
                  status: '待执行',
                },
              ]
            : [task]
        })
      }
      if (id === generation.current) {
        setData(next)
        setMessage('')
      }
    } catch (e) {
      if (id === generation.current) {
        setData(null)
        setMessage(
          e instanceof ApiError
            ? e.status === 401
              ? ''
              : e.message
            : '工作区加载失败，请检查服务连接',
        )
      }
    } finally {
      if (id === generation.current) setReady(true)
    }
  }
  const [route, setRequested] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [popup, setPopup] = useState('')
  const [toast, setToast] = useState('')
  const [read, setRead] = useState(false)
  const user = data?.user
  const [scheduleDept, scheduleStaff] =
    user?.role === '超级管理员' && route.startsWith('科室排班/')
      ? route.slice('科室排班/'.length).split('/')
      : []
  const requested = scheduleDept ? '科室排班' : route
  const links = data?.permissions ?? []
  const page = links.includes(requested) ? requested : (links[0] ?? '')
  useEffect(() => {
    const update = () => {
      setRequested(pageFromHash())
      setPopup('')
      setDrawer(false)
    }
    update()
    const bus = new BroadcastChannel('hos.session')
    channel.current = bus
    const refresh = () => {
      setPopup('')
      setData(null)
      setReady(false)
      void reload()
    }
    bus.onmessage = refresh
    window.addEventListener('hos:refresh', refresh)
    void reload()
    window.addEventListener('hashchange', update)
    return () => {
      generation.current++
      bus.close()
      window.removeEventListener('hos:refresh', refresh)
      window.removeEventListener('hashchange', update)
    }
  }, [])
  useEffect(() => {
    document.title = (user ? page : '登录') + ' · 智慧医院'
  }, [user, page])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 2400)
    return () => clearTimeout(timer)
  }, [toast])
  function go(name: string) {
    location.hash = encodeURIComponent(name)
    setRequested(name)
    setPopup('')
    setDrawer(false)
    window.scrollTo(0, 0)
  }
  if (!ready) return <main className="empty">正在加载工作区…</main>
  if (!data || !user)
    return (
      <>
        <Login
          message={message}
          onLogin={async () => {
            go('')
            await reload()
            channel.current?.postMessage('login')
          }}
        />
        {toast && (
          <div role="status" className="toast">
            {toast}
          </div>
        )}
      </>
    )
  const source = data
  function endSession(notice = '') {
    generation.current++
    setData(null)
    setRead(false)
    setMessage('')
    setToast(notice)
    go('登录')
    channel.current?.postMessage('logout')
  }
  async function save(path: string, method: string, body: unknown, success: string) {
    const version = generation.current
    const result = await request<{ signedOut?: boolean }>(path, source, method, body)
    if (version !== generation.current) return
    if (result?.signedOut) return endSession(success)
    await reload()
    setToast(success)
    if (path === '/me/department' || path.startsWith('/roles/'))
      channel.current?.postMessage('changed')
  }
  const current = user
  const deptName = (id: string) => data.departments.find((d) => d.id === id)?.name ?? '全院'
  const person = (id: string) =>
    data.users.find((u) => u.id === id)?.name ??
    data.patients.find((p) => p.doctor === id)?.doctorName ??
    id
  const staff = data.users.filter(
    (u) => u.dept === current.dept || u.otherDepts?.includes(current.dept),
  )
  const patients = data.patients
  const entries = data.entries
  function commit(patch: Partial<Data>, message: string) {
    setData((prev) => (prev ? { ...prev, ...patch } : prev))
    setToast(message + '（本次演示）')
  }
  const allowed = (name: string) => links.includes(name)
  const screens = { 超级管理员: Admin, 科室主任: Department, 医生: Doctor, 护士: Nursing }
  const Screen = screens[current.role]
  const toggle = () =>
    window.matchMedia('(max-width: 880px)').matches ? setDrawer(!drawer) : setCollapsed(!collapsed)
  return (
    <Context.Provider
      value={{
        data,
        user,
        page,
        scheduleDept,
        scheduleStaff,
        staff,
        patients,
        entries,
        commit,
        save,
        notify: setToast,
        allowed,
        deptName,
        person,
        go,
      }}
    >
      <div className={'shell' + (collapsed ? ' collapsed' : '') + (drawer ? ' drawer' : '')}>
        {drawer && (
          <button className="shade" aria-label="关闭导航" onClick={() => setDrawer(false)} />
        )}
        <aside>
          <Logo />
          <button className="close-nav icon" aria-label="关闭菜单" onClick={() => setDrawer(false)}>
            <X />
          </button>
          <nav>
            {links.map((item) => {
              const Icon = icons[item] ?? Building2
              return (
                <button
                  key={item}
                  title={item}
                  aria-current={page === item ? 'page' : undefined}
                  onClick={() => go(item)}
                >
                  <Icon />
                  <span>{item}</span>
                </button>
              )
            })}
          </nav>
          <button className="side-setting" title="个人设置" onClick={() => setPopup('个人设置')}>
            <Settings />
            <span>个人设置</span>
          </button>
        </aside>
        <section className="workspace">
          <header className="topbar">
            <button className="icon" aria-label="切换导航" onClick={toggle}>
              <PanelLeft className="desktop" />
              <Menu className="mobile" />
            </button>
            <i />
            <div className="org">
              {data.hospital.医院名称}
              {user.dept !== 'all' && (
                <>
                  <span>/</span>
                  {user.otherDepts?.length ? (
                    <select
                      aria-label="切换科室"
                      value={user.dept}
                      onChange={async (e) => {
                        const department = e.target.value
                        if (!window.confirm('切换科室将清除未保存内容，是否继续？')) return
                        setReady(false)
                        setPopup('')
                        try {
                          await save(
                            '/me/department',
                            'PUT',
                            { department, expectedVersion: data.version },
                            '已切换至' + deptName(department),
                          )
                        } catch {
                          await reload()
                          setToast('切换失败，已刷新工作区')
                        }
                      }}
                    >
                      {[user.dept, ...user.otherDepts].map((id) => (
                        <option key={id} value={id}>
                          {deptName(id)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    deptName(user.dept)
                  )}
                </>
              )}
            </div>
            <button
              className="icon bell"
              aria-label="通知"
              onClick={() => {
                setRead(true)
                setPopup('通知')
              }}
            >
              <Bell />
              {!read && <b />}
            </button>
            <i />
            <button
              className="account"
              title="账号设置或退出登录"
              aria-label="账号菜单"
              onClick={() => setPopup('当前账号')}
            >
              <Avatar user={user} />
              <span>
                {user.name}
                <small>{user.role}</small>
              </span>
              <ChevronDown size={16} />
            </button>
          </header>
          <main key={user.id + user.dept + page} className="content">
            {['医生', '护士'].includes(user.role) && page !== '患者档案' && (
              <p className="filters">诊疗与护理录入仅供演示，刷新或切换科室后将清空。</p>
            )}
            {requested && requested !== '登录' && !links.includes(requested) ? (
              <p role="alert">无权访问该页面，请从导航中选择其他功能。</p>
            ) : page === '运行监控' ? (
              <MonitorPage />
            ) : (
              <Screen />
            )}
          </main>
        </section>
        {popup === '当前账号' && (
          <Modal title={popup} close={() => setPopup('')}>
            <div className="summary">
              {user.name} · {user.id} · {user.role}
            </div>
            <footer>
              <button className="secondary" onClick={() => setPopup('个人设置')}>
                <Settings />
                个人设置
              </button>
              <button
                className="secondary"
                onClick={async () => {
                  try {
                    await request('/auth/logout', data, 'POST', {})
                    endSession()
                  } catch {
                    setPopup('')
                    setToast('退出失败，请刷新后重试')
                  }
                }}
              >
                <LogOut />
                退出登录
              </button>
            </footer>
          </Modal>
        )}
        {popup === '通知' && (
          <Modal title="院内通知" close={() => setPopup('')}>
            <div className="summary">{data.settings.系统公告}</div>
          </Modal>
        )}
        {popup === '个人设置' && (
          <Editor
            title="个人设置"
            fields={[
              { name: '姓名', value: user.name },
              { name: '工号', readOnly: true, value: user.id },
              { name: '系统角色', readOnly: true, value: user.role },
              { name: '联系电话', value: user.phone, optional: true, type: 'tel' },
            ]}
            close={() => setPopup('')}
            submit={(form) =>
              save(
                '/me',
                'PATCH',
                { name: form.姓名, phone: form.联系电话, expectedVersion: user.version },
                '个人资料已更新',
              )
            }
          />
        )}
        {toast && (
          <div role="status" className="toast">
            <Check />
            {toast}
          </div>
        )}
      </div>
    </Context.Provider>
  )
}
