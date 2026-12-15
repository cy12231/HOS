import { useState } from 'react'
import { Building2, CheckCircle, ClipboardList, Edit3, Plus, Users } from 'lucide-react'
import { Badge, Editor, Filter, Metrics, Person, SearchBox, Table, Title, type Field } from './ui'
import {
  menus,
  roles,
  uid,
  useHospital,
  type Role,
  type User,
  type Department as Dept,
} from './model'

export function Personnel({ local = false }: { local?: boolean }) {
  const { data, staff, page, commit, user, deptName } = useHospital()
  const [keyword, search] = useState('')
  const [role, setRole] = useState('')
  const [dept, setDept] = useState('')
  const [status, setStatus] = useState('')
  const [edit, setEdit] = useState<User | null | 'new'>(null)
  const active = edit && edit !== 'new' ? edit : null
  const departments = data.departments.map((d) => ({ value: d.id, label: d.name }))
  const members = local ? staff.filter((u) => ['医生', '护士'].includes(u.role)) : data.users
  const rows = members.filter(
    (u) =>
      (u.name + u.id).includes(keyword.trim()) &&
      (!role || role === u.role) &&
      (!dept || dept === u.dept || u.otherDepts?.includes(dept)) &&
      (!status || u.active === (status === '启用')),
  )
  const availableRoles = local ? ['医生', '护士'] : [...roles]
  const fields: Field[] = [
    { name: '姓名', value: active?.name },
    { name: '工号', value: active?.id, readOnly: !!active },
    { name: '系统角色', value: active?.role ?? '医生', options: availableRoles },
    {
      name: '所属科室',
      value: active?.dept ?? departments[0]?.value,
      options: local
        ? departments.filter((d) => d.value === user.dept)
        : [...departments, { label: '全院', value: 'all' }],
    },
    { name: '联系电话', type: 'tel', value: active?.phone, optional: true },
    {
      name: '账号状态',
      value: active && !active.active ? '停用' : '启用',
      options: ['启用', '停用'],
    },
  ]
  const label = local ? '人员' : '用户'
  return (
    <>
      <Title
        action={
          !local && (
            <button className="primary" onClick={() => setEdit('new')}>
              <Plus />
              新增用户
            </button>
          )
        }
      >
        {page}
      </Title>
      <section className="panel">
        <div className="filters">
          <SearchBox value={keyword} onChange={search} placeholder="搜索姓名或工号" />
          {!local && (
            <Filter
              label="全部科室"
              items={[...departments, { label: '全院', value: 'all' }]}
              value={dept}
              set={setDept}
            />
          )}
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
              local
                ? deptName(user.dept)
                : [u.dept, ...(u.otherDepts ?? [])].map(deptName).join('、'),
              <Badge key="role" value={u.role} />,
              <span key="status" className={'dot ' + (u.active ? 'green-dot' : '')}>
                {u.active ? '启用' : '停用'}
              </span>,
              <button key="edit" className="link" onClick={() => setEdit(u)}>
                <Edit3 size={15} />
                编辑
              </button>,
            ],
          }))}
        />
      </section>
      {edit && (
        <Editor
          title={(active ? '编辑' : '新增') + label}
          close={() => setEdit(null)}
          fields={
            local
              ? fields.map((f) =>
                  ['系统角色', '所属科室', '账号状态'].includes(f.name)
                    ? {
                        name: f.name,
                        readOnly: true,
                        value: f.name === '所属科室' ? deptName(user.dept) : f.value,
                      }
                    : f,
                )
              : fields
          }
          submit={(f) => {
            if (!/^\d{4,10}$/.test(f.工号!)) return '工号需为 4 至 10 位数字'
            if (!active && data.users.some((u) => u.id === f.工号)) return '该工号已存在'
            const next: User = {
              name: f.姓名!,
              photo: active?.photo ?? -1,
              id: f.工号!,
              phone: f.联系电话!,
              dept: local ? active!.dept : f.所属科室!,
              otherDepts:
                active && f.系统角色 === active.role && (local || f.所属科室 === active.dept)
                  ? active.otherDepts
                  : [],
              active: f.账号状态 === '启用',
              role: f.系统角色 as Role,
            }
            if ((next.role === '超级管理员') !== (next.dept === 'all'))
              return '超级管理员请选择全院，其他角色请选择具体科室'
            if (active?.id === user.id && (!next.active || next.role !== user.role))
              return '当前登录账号需保留管理权限'
            if (
              active &&
              data.shifts.some((s) => s.staff === active.id) &&
              (next.dept !== active.dept || next.role !== active.role || !next.active)
            )
              return '请先调整此人员的排班'
            commit(
              {
                users: active
                  ? data.users.map((u) => (u.id === active.id ? next : u))
                  : [next, ...data.users],
              },
              label + (active ? '资料已更新' : '已添加'),
            )
          }}
        />
      )}
    </>
  )
}

function Logs({ preview = false }: { preview?: boolean }) {
  const { data, person, deptName } = useHospital()
  const [query, setQuery] = useState('')
  const rows = preview
    ? data.logs.slice(0, 6)
    : data.logs.filter((l) =>
        [person(l.actor), l.action, l.time, deptName(l.dept)].join(' ').includes(query.trim()),
      )
  return (
    <section className="panel">
      {preview ? (
        <h2>最近操作</h2>
      ) : (
        <div className="filters">
          <SearchBox value={query} onChange={setQuery} placeholder="搜索人员、科室、操作或时间" />
        </div>
      )}
      <Table
        key={query}
        columns={['操作人员', '所属科室', '操作内容', '时间']}
        limit={preview ? 6 : undefined}
        rows={rows.map((l, i) => ({
          id: String(i),
          cells: [person(l.actor), deptName(l.dept), l.action, l.time],
        }))}
      />
    </section>
  )
}

function Permissions() {
  const { data, commit } = useHospital()
  const [role, setRole] = useState<Role>('医生')
  const denied = data.denied[role] ?? []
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
      {menus[role].map((name, i) => {
        const fixed = !i || name === '角色权限'
        return (
          <label className="check-row" key={name}>
            {name}
            <span>
              {fixed ? '基础权限' : ''}
              <input
                type="checkbox"
                disabled={fixed}
                checked={!denied.includes(name)}
                onChange={(e) => {
                  const next = e.target.checked
                    ? denied.filter((p) => p !== name)
                    : [...denied, name]
                  commit({ denied: { ...data.denied, [role]: next } }, role + '页面权限已更新')
                }}
              />
            </span>
          </label>
        )
      })}
    </section>
  )
}

function Departments() {
  const { data, commit } = useHospital()
  const [edit, setEdit] = useState<Dept | 'new' | null>(null)
  const current = edit === 'new' ? null : edit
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
          columns={['科室名称', '所在位置', '科室主任', '人员数量', '操作']}
          rows={data.departments.map((d) => {
            const staff = data.users.filter((u) => u.dept === d.id)
            return {
              id: d.id,
              cells: [
                d.name,
                d.location,
                staff.find((u) => u.role === '科室主任')?.name ?? '待分配',
                staff.length,
                <button className="link" key={d.id} onClick={() => setEdit(d)}>
                  编辑
                </button>,
              ],
            }
          })}
        />
      </section>
      {edit && (
        <Editor
          title={current ? '编辑科室' : '新增科室'}
          close={() => setEdit(null)}
          fields={[
            { name: '科室名称', value: current?.name },
            { name: '所在位置', value: current?.location },
          ]}
          submit={(f) => {
            if (data.departments.some((d) => d.id !== current?.id && d.name === f.科室名称))
              return '科室名称已存在'
            const next = { id: current?.id ?? uid(), name: f.科室名称!, location: f.所在位置! }
            commit(
              {
                departments: current
                  ? data.departments.map((d) => (d.id === next.id ? next : d))
                  : [...data.departments, next],
              },
              '科室信息已保存',
            )
          }}
        />
      )}
    </>
  )
}

function Settings() {
  const { data, commit, page } = useHospital()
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
            commit(
              hospital
                ? { hospital: { ...data.hospital, ...f } }
                : { settings: { ...data.settings, ...f } },
              '设置已保存',
            )
          }
        />
      )}
    </section>
  )
}

export default function Admin() {
  const { page, data, allowed, go } = useHospital()
  if (page === '用户管理') return <Personnel />
  if (page === '科室管理') return <Departments />
  return (
    <>
      <Title>{page}</Title>
      {page === '系统概览' ? (
        <>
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
          {allowed('操作日志') && <Logs preview />}
        </>
      ) : page === '操作日志' ? (
        <Logs />
      ) : page === '角色权限' ? (
        <Permissions />
      ) : (
        <Settings />
      )}
    </>
  )
}
