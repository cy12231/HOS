'use client'

import { useEffect, useRef, useState } from 'react'
import { BusinessLookupEntry, KnowledgeEntry } from '../features/knowledge'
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
  AlertTriangle,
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
import { sessionEvents } from '../features/session-events'
import { Context, type Data } from '../features/model'
import { ApiError, loadWorkspace, request } from '../features/api'
import { Avatar, Modal, Editor } from '../features/ui'
import Admin from '../features/admin'
import Department from '../features/department'
import Doctor from '../features/doctor'
import Cashier, { cashierMenus } from '../features/cashier'
import { CreditCard, ReceiptText, Undo2 } from 'lucide-react'
import Nursing from '../features/nursing'
import WindowAttendance from '../features/window-attendance'
import WindowHandover from '../features/window-handover'
import WindowRequests from '../features/window-request'
import WindowOperations from '../features/window-operations'
import WindowCalendar from '../features/window-calendar'
import MonitorPage from '../features/monitor'

const icons: Record<string, LucideIcon> = {
  收费工作台: LayoutDashboard,
  挂号管理: CalendarDays,
  门诊收费: CreditCard,
  收费记录: ReceiptText,
  退费管理: Undo2,
  票据管理: FileText,
  日结对账: BarChart3,
  患者管理: IdCard,
  收费项目: ClipboardList,
  收费窗口: Building2,
  收费窗口排班: CalendarDays,
  本科室窗口排班: CalendarDays,
  我的排班: CalendarDays,
  上下班签到: ClipboardCheck,
  在岗监管: Monitor,
  交接班记录: FileClock,
  调班申请: CalendarDays,
  调班审批: ClipboardCheck,
  窗口运营统计: BarChart3,
  窗口异常监管: AlertTriangle,
  交接班管理: Users,
  班结: ClipboardList,
  财务监管: BarChart3,
  门诊出诊: CalendarDays,
  号源管理: ClipboardCheck,
  我的出诊: CalendarDays,
  诊断管理: Stethoscope,
  患者报到: IdCard,
  候诊管理: Users,
  护理患者: FolderHeart,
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

function Login({
  onLogin,
  message,
  reconnect,
}: {
  onLogin: () => Promise<void>
  message: string
  reconnect?: () => Promise<void>
}) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [upgrade, setUpgrade] = useState(false)
  const verifyLegacy = needsPasswordUpgrade(password) && !upgrade
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [demo, setDemo] = useState<boolean | null>(null)
  useEffect(() => {
    request<{ demo: boolean }>('/auth/mode')
      .then((v) => setDemo(v.demo))
      .catch(() => setDemo(null))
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
          if (!verifyLegacy && !validPassword(upgrade ? newPassword : password))
            return setError(passwordError)
          if (upgrade && newPassword !== form.get('confirmPassword'))
            return setError('两次输入的新密码不一致')
          setBusy(true)
          setError('')
          try {
            const result = await request<{ requiresPasswordUpgrade?: boolean }>(
              '/auth/login',
              undefined,
              'POST',
              {
                login: login.trim(),
                password,
                newPassword,
                verifyLegacy: verifyLegacy || undefined,
              },
            )
            if (verifyLegacy) {
              if (result.requiresPasswordUpgrade !== true)
                return setError('原密码验证未完成，请重新登录。')
              setUpgrade(true)
              return
            }
            setUpgrade(false)
            setPassword('')
            await onLogin()
          } catch (e) {
            if (e instanceof ApiError && e.status === 401 && (verifyLegacy || upgrade)) {
              setUpgrade(false)
              return setError(
                '工号、密码或科室任职无效，密码未更改。请核对当前环境的密码，已修改过密码请直接使用新密码登录。',
              )
            }
            setError(e instanceof ApiError ? e.message : '登录失败，请检查服务连接')
          } finally {
            setBusy(false)
          }
        }}
      >
        <Logo />
        <h1>登录工作台</h1>
        <div className="portal-tabs">
          <strong>职工登录</strong>
          <a href="/patient">患者登录</a>
        </div>
        <label>
          工号
          <input
            required
            value={login}
            disabled={busy}
            onChange={(e) => {
              setLogin(e.target.value)
              setUpgrade(false)
              setError('')
            }}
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
            disabled={busy}
            onChange={(e) => {
              setPassword(e.target.value)
              setUpgrade(false)
              setError('')
            }}
            autoComplete="current-password"
            placeholder={'请输入 ' + passwordRange + '密码'}
          />
        </label>
        {verifyLegacy && (
          <p className="summary">
            输入超过 18
            位。仅旧版账号需要验证长密码。请确认使用的是当前系统的登录密码，复制时只取等号后的值。
          </p>
        )}
        {upgrade && (
          <>
            <p className="summary">原密码已验证。请设置 6 至 18 位新密码，更新后将自动登录。</p>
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
        {reconnect && (
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              setError('')
              try {
                await reconnect()
              } finally {
                setBusy(false)
              }
            }}
          >
            重新加载工作区
          </button>
        )}
        <button disabled={busy} className="primary">
          {busy
            ? verifyLegacy
              ? '验证中…'
              : '登录中…'
            : upgrade
              ? '更新密码并登录'
              : verifyLegacy
                ? '验证原密码'
                : '登录'}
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
                '10026': '接班护士',
                '20001': '收费员',
              }).map(([id, title]) => (
                <button
                  type="button"
                  key={id}
                  className={login === id ? 'picked' : ''}
                  onClick={() => {
                    setLogin(id)
                    setPassword('123456')
                    setUpgrade(false)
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
  const channel = useRef<ReturnType<typeof sessionEvents> | null>(null)
  const workspaceRequest = useRef<AbortController | null>(null)
  const [canReconnect, setCanReconnect] = useState(false)
  async function reload(afterLogin = false) {
    workspaceRequest.current?.abort()
    const controller = new AbortController()
    workspaceRequest.current = controller
    const id = ++generation.current
    try {
      const next = await loadWorkspace(controller.signal)
      if (id === generation.current) {
        setData(next)
        setMessage('')
        setCanReconnect(false)
        return true
      }
    } catch (e) {
      if (id === generation.current) {
        setData(null)
        const needLogin = e instanceof ApiError && e.status === 401
        setCanReconnect(!needLogin)
        const detail = e instanceof ApiError ? e.message : '请检查服务连接后重试。'
        setMessage(
          needLogin
            ? afterLogin
              ? '登录会话未生效，请检查浏览器是否允许本网站使用 Cookie。'
              : ''
            : (afterLogin ? '登录已通过，工作区加载失败。' : '工作区加载失败。') + detail,
        )
      }
    } finally {
      if (id === generation.current) setReady(true)
    }
    return false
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
  const calendarName =
    user?.role === '超级管理员'
      ? '收费窗口排班'
      : user?.role === '科室主任'
        ? '本科室窗口排班'
        : '我的排班'
  const windowRoute =
    user?.role === '超级管理员' && route.startsWith('收费窗口排班/') ? route.split('/') : undefined
  const review =
    user?.role === '超级管理员'
      ? /^(财务监管|在岗监管|交接班记录)\/(20\d\d-\d\d-\d\d)$/.exec(route)
      : null
  const requested = scheduleDept ? '科室排班' : windowRoute ? calendarName : (review?.[1] ?? route)
  const baseLinks =
    user?.role === '收费员' ? cashierMenus(data?.permissions ?? []) : (data?.permissions ?? [])
  const links = [...baseLinks]
  if (data?.windowPermissions?.includes(calendarName)) {
    const index = links.indexOf(
      user?.role === '超级管理员'
        ? '收费窗口'
        : user?.role === '科室主任'
          ? '科室排班'
          : '收费工作台',
    )
    links.splice(index < 0 ? links.length : index + 1, 0, calendarName)
  }
  const dutyName = user?.role === '超级管理员' ? '在岗监管' : '上下班签到'
  if (data?.windowPermissions?.includes(dutyName)) {
    const index = links.indexOf(calendarName)
    links.splice(index < 0 ? Math.min(links.length, 1) : index + 1, 0, dutyName)
  }
  const requestPage = user?.role === '超级管理员' ? '调班审批' : '调班申请'
  if (data?.windowPermissions?.includes(requestPage)) {
    const index = links.indexOf(dutyName)
    links.splice(index < 0 ? links.length : index + 1, 0, requestPage)
  }
  const settlementPages = (
    user?.role === '超级管理员' ? ['交接班记录'] : ['交接班管理', '班结']
  ).filter((name) => data?.windowPermissions?.includes(name))
  const at = links.indexOf(user?.role === '超级管理员' ? dutyName : '日结对账')
  links.splice(
    at < 0 ? links.length : user?.role === '超级管理员' ? at + 1 : at,
    0,
    ...settlementPages,
  )
  const operationPages = ['窗口运营统计', '窗口异常监管'].filter(
    (name) =>
      data?.windowPermissions?.includes(name) &&
      ['财务监管', '在岗监管', '交接班记录'].every((source) => links.includes(source)),
  )
  const financeIndex = links.indexOf('财务监管')
  links.splice(financeIndex < 0 ? links.length : financeIndex, 0, ...operationPages)
  const page = links.includes(requested) ? requested : (links[0] ?? '')
  useEffect(() => {
    const update = () => {
      setRequested(pageFromHash())
      setPopup('')
      setDrawer(false)
    }
    update()
    const refresh = () => {
      setPopup('')
      setData(null)
      setReady(false)
      void reload()
    }
    const bus = sessionEvents('hos.session', refresh)
    channel.current = bus
    window.addEventListener('hos:refresh', refresh)
    void reload()
    window.addEventListener('hashchange', update)
    return () => {
      generation.current++
      workspaceRequest.current?.abort()
      channel.current = null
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
          reconnect={
            canReconnect
              ? async () => {
                  await reload()
                }
              : undefined
          }
          onLogin={async () => {
            go('')
            if (await reload(true)) channel.current?.postMessage('login')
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
    workspaceRequest.current?.abort()
    setCanReconnect(false)
    setData(null)
    setRead(false)
    setMessage('')
    setToast(notice)
    go('登录')
    channel.current?.postMessage('logout')
  }
  async function save(path: string, method: string, body: unknown, success: string, key?: string) {
    const version = generation.current
    const result = await request<{ signedOut?: boolean }>(
      path,
      source,
      method,
      body,
      undefined,
      key,
    )
    if (version !== generation.current) return
    if (result?.signedOut) return endSession(success)
    await reload()
    setToast(success)
    if (path === '/me/department' || path.startsWith('/roles/'))
      channel.current?.postMessage('changed')
  }
  const current = user
  const deptName = (id: string) => data.departments.find((d) => d.id === id)?.name ?? '全院'
  const person = (id: string) => data.users.find((u) => u.id === id)?.name ?? id
  const staff = data.users.filter(
    (u) => u.dept === current.dept || u.otherDepts?.includes(current.dept),
  )
  const allowed = (name: string) => links.includes(name)
  const screens = { 超级管理员: Admin, 科室主任: Department, 医生: Doctor, 护士: Nursing }
  const Screen = current.role === '收费员' ? Cashier : screens[current.role]
  const toggle = () =>
    window.matchMedia('(max-width: 880px)').matches ? setDrawer(!drawer) : setCollapsed(!collapsed)
  return (
    <Context.Provider
      value={{
        data,
        user,
        page,
        reviewDay: review?.[2],
        scheduleDept,
        scheduleStaff,
        staff,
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
                  <span>
                    {item === '交接班' ? '护理交接班' : item === '患者档案' ? '患者管理' : item}
                  </span>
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
            {data.knowledgeEnabled && <BusinessLookupEntry />}
            <KnowledgeEntry
              key={user.id + ':' + user.dept + ':' + user.role}
              who={{ name: user.name, role: user.role, version: data.version, csrf: data.csrf }}
            />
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
              <p className="filters">仅供模拟数据测试。切换页面或科室前，请先保存当前录入。</p>
            )}
            {requested && requested !== '登录' && !links.includes(requested) ? (
              <p role="alert">无权访问该页面，请从导航中选择其他功能。</p>
            ) : operationPages.includes(page) ? (
              <WindowOperations />
            ) : page === requestPage ? (
              <WindowRequests />
            ) : settlementPages.includes(page) ? (
              <WindowHandover key={route} />
            ) : page === dutyName ? (
              <WindowAttendance key={[user.id, user.dept, route].join('/')} />
            ) : page === calendarName ? (
              <WindowCalendar
                key={[user.id, user.dept, route].join('/')}
                initialWindow={windowRoute?.[1]}
                initialDay={windowRoute?.[2]}
              />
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
