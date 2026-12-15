import { useState } from 'react'
import { CircleCheckBig, CircleUserRound, ClipboardList, Plus, RefreshCw } from 'lucide-react'
import { uid, clock, useHospital, type Entry } from './model'
import { Badge, Editor, Empty, Filter, Metrics, SearchBox, Table, Title, type Field } from './ui'

function newFields(kind: string, nurses: string[]): Field[] {
  switch (kind) {
    case '护理任务':
      return [{ name: '任务内容' }, { name: '计划时间', type: 'time', value: clock() }]
    case '生命体征':
      return [
        { name: '体温', label: '体温（℃）', type: 'number' },
        { name: '脉搏', label: '脉搏（次/分）', type: 'number' },
        { name: '采集时间', type: 'time', value: clock() },
      ]
    case '交接班':
      return [
        { name: '接班人', options: nurses },
        { name: '患者状态' },
        { name: '未完成事项', type: 'textarea' },
      ]
    default:
      return [{ name: '患者状态' }, { name: '护理措施', type: 'textarea' }, { name: '护理结果' }]
  }
}

export default function Nursing() {
  const { data, user, page, entries, staff, patients, person, commit, allowed } = useHospital()
  const overview = page === '护理工作台'
  const orders = page === '医嘱执行'
  const kind = overview ? '护理任务' : orders ? '医嘱' : page
  const tasks = kind === '护理任务' || orders
  const [status, filter] = useState(orders ? '待执行' : '')
  const [query, search] = useState('')
  const [selected, select] = useState('')
  const [modal, show] = useState<'create' | 'finish' | null>(null)
  const name = (id: string) => patients.find((p) => p.id === id)?.name ?? ''
  const items = entries.filter(
    (e) => e.kind === kind && (kind !== '护理任务' || e.author === user.id),
  )
  const visible = items.filter(
    (t) => (!status || status === t.status) && (name(t.patient) + t.content).includes(query.trim()),
  )
  const current = visible.find((e) => e.id === selected) ?? visible[0]
  const patient = patients.find((p) => p.id === current?.patient)
  const nurses = staff
    .filter((u) => u.role === '护士' && u.id !== user.id && u.active)
    .map((u) => u.name)
  const createLabel = kind === '护理任务' ? '新建任务' : kind === '交接班' ? '新增交接' : '新增记录'
  const canManage = !overview || allowed('护理任务')
  function update(entry: Entry, patch: Partial<Entry>, msg: string) {
    commit(
      {
        entries: data.entries.map((item) => (item.id === entry.id ? { ...item, ...patch } : item)),
      },
      msg,
    )
    if (status) filter('')
  }
  return (
    <>
      <Title
        action={
          !orders &&
          canManage && (
            <button className="primary" disabled={!patients.length} onClick={() => show('create')}>
              <Plus />
              {createLabel}
            </button>
          )
        }
      >
        {page}
      </Title>
      {overview && (
        <Metrics
          items={[
            ['待执行', items.filter((e) => e.status === '待执行').length, ClipboardList, 'orange'],
            ['进行中', items.filter((e) => e.status === '进行中').length, RefreshCw, 'blue'],
            ['已完成', items.filter((e) => e.status === '已完成').length, CircleCheckBig, 'aqua'],
          ]}
        />
      )}
      <div className="nursing">
        <section className="panel">
          <div className="row between filters">
            {overview ? (
              <h2>今日护理任务</h2>
            ) : (
              <SearchBox value={query} onChange={search} placeholder="搜索患者或内容" />
            )}
            {tasks && (
              <Filter
                value={status}
                set={filter}
                items={orders ? ['待执行', '已执行', '已停止'] : ['待执行', '进行中', '已完成']}
                label={orders ? '全部医嘱' : '全部任务'}
              />
            )}
          </div>
          <Table
            key={query + status}
            selected={current?.id}
            onPageChange={select}
            limit={5}
            columns={['时间', '患者', kind === '护理任务' ? '任务内容' : kind, '状态', '操作']}
            rows={visible.map((e) => ({
              id: e.id,
              cells: [
                e.time,
                <button key="patient" onClick={() => select(e.id)}>
                  {name(e.patient)}
                </button>,
                <button className="truncate-cell" key="description" onClick={() => select(e.id)}>
                  {e.content}
                </button>,
                <Badge key="badge" value={e.status} />,
                <button
                  key="register"
                  className="link"
                  onClick={() => {
                    select(e.id)
                    if (canManage && e.status === '待执行') show('finish')
                  }}
                >
                  {canManage && e.status === '待执行' ? '登记' : '查看'}
                </button>,
              ],
            }))}
          />
        </section>
        <section className="panel task-detail">
          <h2>{kind === '护理任务' ? '任务' : kind}详情</h2>
          {current && patient ? (
            <>
              <div className="row patient-info">
                <CircleUserRound size={34} />
                <strong>{patient.name}</strong>
                {patient.sex} {patient.age}岁
              </div>
              <dl>
                <dt>{orders ? '医嘱内容' : tasks ? '任务内容' : '记录内容'}</dt>
                <dd>{current.content}</dd>
                <dt>{kind === '护理任务' ? '计划时间' : '记录时间'}</dt>
                <dd>{current.time}</dd>
                <dt>{orders ? '开具医生' : '责任护士'}</dt>
                <dd>{person(current.author)}</dd>
                <dt>当前状态</dt>
                <dd>
                  <Badge value={current.status} />
                </dd>
                {current.executor && (
                  <>
                    <dt>执行护士</dt>
                    <dd>{person(current.executor)}</dd>
                    <dt>执行结果</dt>
                    <dd>{current.result}</dd>
                  </>
                )}
              </dl>
              {canManage && tasks && ['待执行', '进行中'].includes(current.status) && (
                <div className="task-actions">
                  {!orders && current.status === '待执行' && (
                    <button
                      className="secondary"
                      onClick={() => update(current, { status: '进行中' }, '任务已开始')}
                    >
                      开始任务
                    </button>
                  )}
                  <button className="primary" onClick={() => show('finish')}>
                    登记结果
                  </button>
                </div>
              )}
            </>
          ) : (
            <Empty text="暂无详情" />
          )}
        </section>
      </div>
      {modal === 'create' && (
        <Editor
          title={createLabel}
          close={() => show(null)}
          fields={[
            {
              name: '患者',
              options: patients.map((p) => ({ value: p.id, label: p.name + ' · ' + p.id })),
              value: patient?.id,
            },
            ...newFields(kind, nurses),
          ]}
          submit={(f) => {
            const content =
              kind === '生命体征'
                ? '体温 ' + f.体温 + ' ℃，脉搏 ' + f.脉搏 + ' 次/分'
                : (f.任务内容 ??
                  Object.entries(f)
                    .filter(([key]) => key !== '患者')
                    .map(([k, v]) => k + '：' + v)
                    .join('，'))
            const item: Entry = {
              id: uid(),
              kind,
              author: user.id,
              patient: f.患者!,
              time: f.计划时间 ?? f.采集时间 ?? clock(),
              content,
              status: tasks ? '待执行' : kind === '交接班' ? '已交接' : '已记录',
            }
            commit({ entries: [item, ...data.entries] }, kind + '已添加')
            filter('')
            search('')
            select(item.id)
          }}
        />
      )}
      {modal === 'finish' && current && (
        <Editor
          title="登记结果"
          close={() => show(null)}
          fields={[
            { name: '患者', readOnly: true, value: name(current.patient) },
            { name: orders ? '医嘱内容' : '任务内容', readOnly: true, value: current.content },
            { name: '执行时间', type: 'time', value: clock() },
            { name: '执行结果', type: 'textarea' },
          ]}
          submit={(f) => {
            if (!['待执行', '进行中'].includes(current.status)) return '状态已变化，请重新核对'
            update(
              current,
              {
                executor: user.id,
                result: f.执行时间 + ' · ' + f.执行结果,
                status: orders ? '已执行' : '已完成',
              },
              '执行结果已登记',
            )
          }}
        />
      )}
    </>
  )
}
