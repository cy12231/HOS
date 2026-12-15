'use client'

import { useEffect, useState } from 'react'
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
import { Context, menus, roles, clock, initialData, type User, type Data } from '../features/model'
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

function demoUser(data: Data, role: User['role']) {
  const choices = data.users.filter((u) => u.active && u.role === role)
  return choices.find((u) => u.photo >= 0) ?? choices[0]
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

function Login({ data, onLogin }: { data: Data; onLogin: (user: User) => void }) {
  const [number, setNumber] = useState('10023')
  const [password, setPassword] = useState('123456')
  const [error, setError] = useState('')
  return (
    <main className="login">
      <div className="login-photo" role="img" aria-label="医院大厅" />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const target = data.users.find((u) => u.id === number.trim())
          if (!target || password !== '123456') return setError('请输入正确的工号和演示密码')
          if (!target.active) return setError('此账号已停用')
          onLogin(target)
        }}
      >
        <Logo />
        <h1>登录工作台</h1>
        <label>
          工号
          <input
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            autoComplete="username"
            placeholder="请输入工号"
          />
        </label>
        <label>
          密码
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            placeholder="请输入密码"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="primary">登录</button>
        <div className="hint">选择演示身份 · 密码 123456</div>
        <div className="login-roles">
          {roles.map((role) => {
            const target = demoUser(data, role)
            return (
              <button
                type="button"
                disabled={!target}
                key={role}
                className={target?.id === number ? 'picked' : ''}
                onClick={() => {
                  if (target) {
                    setNumber(target.id)
                    setPassword('123456')
                    setError('')
                  }
                }}
              >
                {role}
              </button>
            )
          })}
        </div>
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
  const [data, setData] = useState(initialData)
  const [account, setAccount] = useState('10023')
  const [requested, setRequested] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [popup, setPopup] = useState('')
  const [toast, setToast] = useState('')
  const [read, setRead] = useState(false)
  const [department, setDepartment] = useState('')
  const identity = data.users.find((u) => u.id === account && u.active)
  const user = identity?.otherDepts?.includes(department)
    ? { ...identity, dept: department }
    : identity
  const links = user
    ? menus[user.role].filter((item) => !data.denied[user.role]?.includes(item))
    : []
  const page = links.includes(requested) ? requested : (links[0] ?? '')
  useEffect(() => {
    const update = () => {
      setRequested(pageFromHash())
      setPopup('')
      setDrawer(false)
    }
    update()
    setAccount(pageFromHash() === '登录' ? '' : (sessionStorage.getItem('hos.demo') ?? '10023'))
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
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
  function signIn(target: User) {
    setDepartment('')
    setAccount(target.id)
    sessionStorage.setItem('hos.demo', target.id)
    setRead(false)
    setToast('')
    setData((prev) => ({
      ...prev,
      logs: [
        { actor: target.id, action: '登录系统', time: clock(), dept: target.dept },
        ...prev.logs,
      ],
    }))
    go(menus[target.role][0]!)
  }
  if (!user) return <Login data={data} onLogin={signIn} />
  const current = user
  const deptName = (id: string) => data.departments.find((d) => d.id === id)?.name ?? '全院'
  const person = (id: string) => data.users.find((u) => u.id === id)?.name ?? '未分配'
  const staff = data.users.filter(
    (u) => u.dept === current.dept || u.otherDepts?.includes(current.dept),
  )
  const patients = data.patients.filter(
    (p) => p.dept === current.dept && (current.role !== '医生' || p.doctor === current.id),
  )
  const entries = data.entries.filter((item) => patients.some((p) => p.id === item.patient))
  function commit(patch: Partial<Data>, message: string) {
    setData((prev) => ({
      ...prev,
      ...patch,
      logs: [
        { actor: current.id, action: message, time: clock(), dept: current.dept },
        ...prev.logs,
      ],
    }))
    setToast(message)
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
        staff,
        patients,
        entries,
        commit,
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
                  {identity?.otherDepts?.length ? (
                    <select
                      aria-label="切换科室"
                      value={user.dept}
                      onChange={(e) => {
                        setDepartment(e.target.value)
                        setToast('已切换至' + deptName(e.target.value))
                      }}
                    >
                      {[identity.dept, ...identity.otherDepts].map((id) => (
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
              title="切换演示身份或退出登录"
              aria-label="切换演示身份"
              onClick={() => setPopup('切换演示身份')}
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
            {page === '运行监控' ? <MonitorPage /> : <Screen />}
          </main>
        </section>
        {popup === '切换演示身份' && (
          <Modal title={popup} close={() => setPopup('')}>
            <div className="role-list">
              {roles.map((role) => {
                const target = demoUser(data, role)
                return target ? (
                  <button key={role} onClick={() => signIn(target)}>
                    <Avatar user={target} />
                    <strong>{role}</strong>
                    {target.name}
                    {target.id === account && <Check />}
                  </button>
                ) : null
              })}
            </div>
            <footer>
              <button className="secondary" onClick={() => setPopup('个人设置')}>
                <Settings />
                个人设置
              </button>
              <button
                className="secondary"
                onClick={() => {
                  setAccount('')
                  sessionStorage.setItem('hos.demo', '')
                  setPopup('')
                  setToast('')
                  go('登录')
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
              commit(
                {
                  users: data.users.map((u) =>
                    u.id === account ? { ...u, name: form.姓名!, phone: form.联系电话! } : u,
                  ),
                },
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
