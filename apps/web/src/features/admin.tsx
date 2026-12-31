import { useList } from './api'
import { Fragment, useState } from 'react'
import { passwordRange } from '../../../../packages/contracts/password.cjs'
import {
  Building2,
  CalendarDays,
  CheckCircle,
  ClipboardList,
  Edit3,
  KeyRound,
  Plus,
  Users,
} from 'lucide-react'
import {
  Badge,
  Editor,
  Empty,
  Filter,
  Metrics,
  Person,
  SearchBox,
  Table,
  Title,
  type Field,
} from './ui'
import { menus, roles, useHospital, type Role, type User, type Department as Dept } from './model'
import { Schedule } from './department'
import { Assignments } from './assignments'

import { Action, PricePage, Config, OverviewStrip, Registry, FinancePage } from './outpatient'
import { WindowPage } from './windows'
import Slots from './slots'
function Personnel() {
  const { data, page, save, deptName, allowed, go } = useHospital()
  const [keyword, search] = useState('')
  const [role, setRole] = useState('')
  const [dept, setDept] = useState('')
  const [status, setStatus] = useState('')
  const [edit, setEdit] = useState<User | null | 'new'>(null)
  const [settingPassword, setSettingPassword] = useState(false)
  const [workId, setWorkId] = useState('')
  const worker = data.users.find((u) => u.id === workId)
  const workLink = (u: User) => (
    <button className="link" type="button" onClick={() => setWorkId(u.id)}>
      <ClipboardList size={15} />
      查看分工
    </button>
  )
  const active = edit && edit !== 'new' ? edit : null
  const departments = data.departments.map((d) => ({ value: d.id, label: d.name }))
  const rows = data.users.filter(
    (u) =>
      (u.name + u.id).includes(keyword.trim()) &&
      (!role || role === u.role) &&
      (!dept || dept === u.dept || u.otherDepts?.includes(dept)) &&
      (!status || u.active === (status === '启用')),
  )
  const availableRoles = [...roles]
  const fields: Field[] = [
    { name: '姓名', value: active?.name },
    { name: '工号', value: active?.id, readOnly: !!active },
    ...(!active
      ? [
          {
            name: '初始密码',
            type: 'password' as const,
            placeholder: '请输入 ' + passwordRange + '初始密码',
          },
        ]
      : []),
    { name: '系统角色', value: active?.role ?? '医生', options: availableRoles },
    {
      name: '任职科室',
      label: '任职科室（按住 Ctrl 多选，超级管理员无需选择）',
      optional: true,
      options: departments,
      multiple: active ? [active.dept, ...(active.otherDepts ?? [])] : [],
    },
    { name: '联系电话', type: 'tel', value: active?.phone, optional: true },
    {
      name: '账号状态',
      value: active && !active.active ? '停用' : '启用',
      options: ['启用', '停用'],
    },
  ]
  const label = '用户'
  return (
    <>
      <Title
        action={
          <button className="primary" onClick={() => setEdit('new')}>
            <Plus />
            新增用户
          </button>
        }
      >
        {page}
      </Title>
      <section className="panel">
        <div className="filters">
          <SearchBox value={keyword} onChange={search} placeholder="搜索姓名或工号" />
          <Filter label="全院" items={departments} value={dept} set={setDept} />
          <Filter label="全部角色" items={availableRoles} value={role} set={setRole} />
          <Filter label="全部状态" items={['启用', '停用']} value={status} set={setStatus} />
          <button
            className="secondary"
            onClick={() => {
              search('')
              setDept('')
              setRole('')
              setStatus('')
            }}
          >
            重置
          </button>
        </div>
        <Table
          key={[keyword, dept, role, status].join('-')}
          columns={['姓名', '工号', '所属科室', '系统角色', '账号状态', '操作']}
          rows={rows.map((u) => ({
            id: u.id,
            cells: [
              <Person key="name" user={u} />,
              u.id,
              u.dept ? [u.dept, ...(u.otherDepts ?? [])].map(deptName).join('、') : '暂无任职',
              <Badge key="role" value={u.role} />,
              <span key="status" className={'dot ' + (u.active ? 'green-dot' : '')}>
                {u.active ? '启用' : '停用'}
              </span>,
              <div className="row" key="actions">
                <button className="link" onClick={() => setEdit(u)}>
                  <Edit3 size={15} />
                  编辑
                </button>
                {u.role === '收费员' && allowed('收费窗口') ? (
                  <button className="link" onClick={() => go('收费窗口')}>
                    窗口授权
                  </button>
                ) : (
                  workLink(u)
                )}
              </div>,
            ],
          }))}
        />
      </section>
      {edit && (
        <Editor
          title={(active ? '编辑' : '新增') + label}
          secondaryAction={
            active && (
              <div className="row">
                <button type="button" className="link" onClick={() => setSettingPassword(true)}>
                  <KeyRound size={15} />
                  设置密码
                </button>
                {workLink(active)}
              </div>
            )
          }
          close={() => setEdit(null)}
          fields={fields}
          submit={(f) =>
            save(
              active ? '/users/' + active.id : '/users',
              active ? 'PATCH' : 'POST',
              {
                ...(active
                  ? { expectedVersion: active.version }
                  : { login: f.工号, password: f.初始密码 }),
                name: f.姓名,
                phone: f.联系电话,
                role: f.系统角色,
                active: f.账号状态 === '启用',
                departments:
                  f.系统角色 === '超级管理员' ? [] : f.任职科室?.split(',').filter(Boolean),
              },
              f.系统角色 === '收费员'
                ? '账号已保存，请到「收费窗口」核对人员授权'
                : '账号及任职已保存',
            )
          }
        />
      )}
      {active && settingPassword && (
        <Editor
          title="设置密码"
          description={
            active.name +
            '（工号 ' +
            active.id +
            '）' +
            (active.id === data.user.id
              ? '是当前登录账号。设置后将退出所有设备，未保存的资料修改会丢失。'
              : '的新密码将立即生效，该用户需重新登录。其他资料不会同时保存。')
          }
          button="确认设置"
          close={() => setSettingPassword(false)}
          fields={[
            { name: '新密码', type: 'password', placeholder: '请输入 ' + passwordRange + '新密码' },
            { name: '确认新密码', type: 'password', placeholder: '请再次输入新密码' },
          ]}
          submit={async (f) => {
            if (f.新密码 !== f.确认新密码) return '两次输入的新密码不一致'
            await save(
              '/users/' + active.id + '/password',
              'PUT',
              { password: f.新密码, expectedVersion: active.version },
              active.id === data.user.id
                ? '密码已设置，请使用新密码重新登录'
                : active.name + '的密码已设置',
            )
            setEdit({ ...active, version: active.version + 1 })
          }}
        />
      )}
      {worker && (
        <Assignments
          user={worker}
          inEditor={!!active}
          close={() => setWorkId('')}
          edit={() => {
            setWorkId('')
            if (!active) setEdit(worker)
          }}
        />
      )}
    </>
  )
}

type AuditRow = {
  id: string
  actor: string
  dept: string
  action: string
  target: string
  time: string
  requestId?: string
  result: string
}
function LogSearch() {
  const { data, person, deptName } = useHospital()
  const empty = {
    keyword: '',
    action: '',
    target: '',
    from: '',
    to: '',
    dept: '',
    result: '',
    requestId: '',
  }
  const [kind, tab] = useState('')
  const [filters, set] = useState(empty)
  const [active, apply] = useState(empty)
  const query = useList<AuditRow>('/audits', { ...active, kind })
  return (
    <section className="panel">
      <div className="tabs">
        {['', '登录'].map((k) => (
          <button
            key={k}
            className={kind === k ? 'active' : ''}
            onClick={() => {
              tab(k)
              set(empty)
              apply(empty)
            }}
          >
            {k ? '登录日志' : '全部操作'}
          </button>
        ))}
      </div>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault()
          apply(filters)
        }}
      >
        <SearchBox
          value={filters.keyword}
          onChange={(v) => set({ ...filters, keyword: v })}
          placeholder="搜索姓名、工号、操作或编号"
        />
        <select
          aria-label="科室"
          value={filters.dept}
          onChange={(e) => set({ ...filters, dept: e.target.value })}
        >
          <option value="">全部科室</option>
          <option value="all">全院</option>
          {data.departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <select
          aria-label="结果"
          value={filters.result}
          onChange={(e) => set({ ...filters, result: e.target.value })}
        >
          <option value="">全部结果</option>
          <option>成功</option>
          <option>失败</option>
        </select>
        {(['action', 'target', 'requestId', 'from', 'to'] as const).map((k, i) => {
          const label = ['操作内容', '目标编号', '请求编号', '起始日期', '结束日期'][i]
          return (
            <input
              key={k}
              style={{ maxWidth: 185 }}
              aria-label={label}
              placeholder={label}
              type={i > 2 ? 'date' : 'text'}
              value={filters[k]}
              onChange={(e) => set({ ...filters, [k]: e.target.value })}
            />
          )
        })}
        <button className="primary">查询</button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            set(empty)
            apply(empty)
          }}
        >
          重置
        </button>
      </form>
      {query.error || query.loading ? (
        <Empty text={query.error || '正在查询日志…'} />
      ) : (
        <Table
          remote={query.remote}
          columns={['操作人员', '科室', '操作内容', '目标', '结果', '时间', '请求编号']}
          rows={query.rows.map((l) => ({
            id: l.id,
            cells: [
              person(l.actor) || l.actor,
              deptName(l.dept) || l.dept,
              l.action,
              l.target,
              l.result,
              new Date(l.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
              l.requestId ?? '历史记录',
            ],
          }))}
        />
      )}
    </section>
  )
}
function RecentLogs() {
  const { data, person, deptName } = useHospital()
  return (
    <section className="panel">
      <h2>最近操作</h2>
      <Table
        columns={['操作人员', '所属科室', '操作内容', '时间']}
        limit={6}
        rows={data.logs.map((l, i) => ({
          id: String(i),
          cells: [person(l.actor), deptName(l.dept), l.action, l.time],
        }))}
      />
    </section>
  )
}

function Permissions() {
  const { data, save, notify, allowed, go } = useHospital()
  const [role, setRole] = useState<Role>('医生')
  const denied = data.denied[role] ?? []
  const windows = data.windowPolicyOptions?.[role] ?? []
  const knowledge = data.knowledgePolicyOptions?.[role] ?? []
  return (
    <section className="panel">
      <div className="tabs">
        {roles.map((r) => (
          <button key={r} className={role === r ? 'active' : ''} onClick={() => setRole(r)}>
            {r}
          </button>
        ))}
      </div>
      <h2>可访问页面</h2>
      {role === '收费员' && (
        <p className="summary">
          这里设置所有收费员可使用的功能。每位收费员还需在任职科室的启用窗口中单独勾选。
          {allowed('收费窗口') && (
            <button type="button" className="link" onClick={() => go('收费窗口')}>
              前往窗口授权
            </button>
          )}
        </p>
      )}
      {[...menus[role], ...windows, ...knowledge].map((name, i) => {
        const needsLookup =
          role === '收费员' &&
          denied.includes('患者查档') &&
          ['新增患者', '账号激活'].includes(name)
        const needsReading = denied.includes('知识阅读') && ['知识下载', '知识问答'].includes(name)
        const fixed = (!i && role !== '收费员') || name === '角色权限'
        return (
          <Fragment key={name}>
            {i === menus[role].length && windows.length > 0 && <h2>收费窗口排班权限</h2>}
            {i === menus[role].length + windows.length && (
              <>
                <h2>知识库权限</h2>
                <p className="summary">
                  这里只设置角色的权限上限。阅读、下载和问答还需在知识库内授权，下载和问答均需阅读权限。
                </p>
              </>
            )}
            {name === '窗口运营统计' && (
              <p className="summary">
                窗口运营统计与窗口异常监管均需同时启用财务监管、在岗监管和交接班记录。
                确认缺勤另需发布排班权限，处理异常交接另需异常交班审批权限。
              </p>
            )}
            <label className="check-row">
              {name}
              <span>
                {fixed
                  ? '基础权限'
                  : needsLookup
                    ? '需先启用患者查档'
                    : needsReading
                      ? '需先启用知识阅读'
                      : ''}
                <input
                  type="checkbox"
                  disabled={fixed || needsLookup || needsReading}
                  checked={!needsLookup && !needsReading && !denied.includes(name)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? denied.filter((p) => p !== name)
                      : [...denied, name]
                    void save(
                      '/roles/' + role + '/permissions',
                      'PUT',
                      { denied: next, expectedVersion: data.policyVersions[role] },
                      role + '权限已更新',
                    ).catch((e) => notify(e.message))
                  }}
                />
              </span>
            </label>
          </Fragment>
        )
      })}
    </section>
  )
}

function Departments() {
  const { data, save, allowed, go } = useHospital()
  const [edit, setEdit] = useState<Dept | 'new' | null>(null)
  const current = edit === 'new' ? null : edit
  const rosterLink = (d: Dept) =>
    allowed('科室排班') && (
      <button
        type="button"
        className="link"
        aria-label={'查看' + d.name + '排班'}
        onClick={() => go('科室排班/' + d.id)}
      >
        <CalendarDays size={16} />
        查看排班
      </button>
    )
  return (
    <>
      <Title
        action={
          <button className="primary" onClick={() => setEdit('new')}>
            <Plus />
            新增科室
          </button>
        }
      >
        科室管理
      </Title>
      <section className="panel">
        <Table
          columns={['科室名称', '所在位置', '科室主任', '人员数量', '状态', '操作']}
          rows={data.departments.map((d) => {
            const staff = data.users.filter((u) => u.dept === d.id || u.otherDepts?.includes(d.id))
            return {
              id: d.id,
              cells: [
                d.name,
                d.location,
                staff.find((u) => u.role === '科室主任')?.name ?? '待分配',
                staff.length,
                d.active ? '启用' : '停用',
                <div key="actions" className="row">
                  <button className="link" onClick={() => setEdit(d)}>
                    编辑
                  </button>
                  {rosterLink(d)}
                  <Action
                    name={d.clinicEnabled ? '关闭门诊' : '启用门诊'}
                    path="/outpatient/clinic"
                    body={{ dept: d.id, enabled: !d.clinicEnabled, expectedVersion: d.version }}
                  />
                </div>,
              ],
            }
          })}
        />
      </section>
      {edit && (
        <Editor
          title={current ? '编辑科室' : '新增科室'}
          close={() => setEdit(null)}
          secondaryAction={current && rosterLink(current)}
          fields={[
            { name: '科室名称', value: current?.name },
            { name: '所在位置', value: current?.location },
            {
              name: '状态',
              options: ['启用', '停用'],
              value: current?.active === false ? '停用' : '启用',
            },
          ]}
          submit={(f) =>
            save(
              current ? '/departments/' + current.id : '/departments',
              current ? 'PATCH' : 'POST',
              {
                name: f.科室名称,
                location: f.所在位置,
                active: f.状态 === '启用',
                expectedVersion: current?.version,
              },
              '科室信息已保存',
            )
          }
        />
      )}
    </>
  )
}

function Settings() {
  const { data, save, page } = useHospital()
  const [edit, setEdit] = useState(false)
  const hospital = page === '医院管理'
  const values = hospital ? data.hospital : data.settings
  return (
    <section className="panel">
      <div className="row between">
        <h2>{hospital ? '医院基本信息' : '通用设置'}</h2>
        <button className="secondary" onClick={() => setEdit(true)}>
          <Edit3 />
          编辑
        </button>
      </div>
      {Object.entries(values).map(([k, v]) => (
        <div key={k} className="check-row">
          {k}
          <b>
            {v}
            {k === '会话超时' ? ' 分钟' : ''}
          </b>
        </div>
      ))}
      {edit && (
        <Editor
          title={page}
          close={() => setEdit(false)}
          fields={Object.entries(values).map(([name, value]) => ({
            name,
            value,
            options:
              name === '每页条数'
                ? ['6', '10', '20']
                : name === '会话超时'
                  ? ['15', '30', '60']
                  : undefined,
          }))}
          submit={(f) =>
            hospital
              ? save(
                  '/hospitals/' + data.hospitalId,
                  'PATCH',
                  {
                    name: f.医院名称,
                    address: f.医院地址,
                    phone: f.联系电话,
                    expectedVersion: data.hospitalVersion,
                  },
                  '医院信息已保存',
                )
              : save(
                  '/settings/general',
                  'PUT',
                  {
                    pageSize: Number(f.每页条数),
                    timeout: Number(f.会话超时),
                    notice: f.系统公告,
                    expectedVersion: data.hospitalVersion,
                  },
                  '设置已保存',
                )
          }
        />
      )}
    </section>
  )
}

export default function Admin() {
  const { page, data, allowed, go, scheduleDept, scheduleStaff, reviewDay } = useHospital()
  if (page === '收费项目') return <PricePage />
  if (page === '收费窗口') return <WindowPage />
  if (page === '财务监管') return <FinancePage key={reviewDay} />
  if (page === '患者管理') return <Registry />
  if (page === '用户管理') return <Personnel />
  if (page === '科室管理') return <Departments />
  if (page === '科室排班') {
    const department = scheduleDept
      ? data.departments.find((d) => d.id === scheduleDept)
      : (data.departments.find((d) => d.active) ?? data.departments[0])
    if (!department)
      return (
        <>
          <Title>科室排班</Title>
          <Empty
            text={
              scheduleDept ? '未找到指定科室，请从侧边栏重新进入。' : '请先在科室管理中创建科室。'
            }
          />
        </>
      )
    return (
      <>
        <Schedule
          key={department.id + '/' + (scheduleStaff ?? '')}
          department={department}
          initialStaff={scheduleStaff}
        />
        <Slots department={department.id} />
      </>
    )
  }
  return (
    <>
      <Title>{page}</Title>
      {page === '系统概览' ? (
        <>
          <OverviewStrip />
          <Metrics
            items={[
              ['科室总数', data.departments.length, Building2, 'aqua'],
              ['用户总数', data.users.length, Users, 'blue'],
              ['启用账号', data.users.filter((u) => u.active).length, CheckCircle, 'green'],
              ['操作记录', data.logs.length, ClipboardList, 'orange'],
            ]}
          />
          <div className="filters">
            {['用户管理', '科室管理', '角色权限', '运行监控'].filter(allowed).map((name) => (
              <button className="secondary" key={name} onClick={() => go(name)}>
                {name}
              </button>
            ))}
          </div>
          {allowed('操作日志') && <RecentLogs />}
        </>
      ) : page === '操作日志' ? (
        <LogSearch />
      ) : page === '角色权限' ? (
        <Permissions />
      ) : (
        <>
          <Settings />
          {page === '系统参数' && <Config />}
        </>
      )}
    </>
  )
}
