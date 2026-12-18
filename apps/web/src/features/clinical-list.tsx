import { ReportFile } from './report-file'
import { Fragment, useState } from 'react'
import { CircleCheckBig, ClipboardList, Clock3, Plus, RefreshCw } from 'lucide-react'
import { useList } from './api'
import { type Patient, useHospital } from './model'
import {
  Badge,
  Editor,
  Empty,
  Filter,
  Metrics,
  Modal,
  SearchBox,
  Table,
  Title,
  type Field,
} from './ui'
import {
  displayTime,
  instant,
  NewEntry,
  textField,
  timeField,
  titles,
  useClinicalWrite,
  type Resource,
} from './clinical-form'

import { Action, money } from './outpatient'
type Entry = {
  hasFile?: boolean
  bill?: {
    number: string
    status: string
    amount: number
    lines: { price: number; quantity: number; name: string; unit: string }[]
  }
  pickup?: string
  id: string
  patient: string
  patientNo: string
  name: string
  sex: string
  age: number | null
  content: string
  details: Record<string, string | number>
  status: string
  version: number
  author: string
  assignee?: string
  createdAt: string
  time: string
  finishedAt?: string
  result?: string
  executor?: string
  exception?: string
  medicines: { medicine: string; quantity: number; directions: string }[]
}
const statuses: Partial<Record<Resource, string[]>> = {
  orders: ['待执行', '已执行', '执行异常', '已停止'],
  'nursing-tasks': ['待执行', '进行中', '已完成'],
  'exam-requests': ['已申请', '检查中', '报告待出', '已出报告', '已撤销'],
  prescriptions: ['已开具', '已取药', '已作废'],
}
const cancellations: Record<string, string> = {
  待执行: '停止医嘱',
  已申请: '撤销申请',
  已开具: '作废处方',
}

function EntryDialog({
  row,
  resource,
  close,
}: {
  row: Entry
  resource: Resource
  close: () => void
}) {
  const { user } = useHospital()
  const save = useClinicalWrite()
  const [action, setAction] = useState('')
  const task = resource === 'nursing-tasks'
  const canExecute = user.role === '护士' && resource === 'orders' && row.status === '待执行'
  const cancel = user.role === '医生' && cancellations[row.status]
  const label =
    row.name +
    ' · ' +
    row.sex +
    ' · ' +
    (row.age === null ? '年龄未填' : row.age + ' 岁') +
    ' · 患者号 ' +
    row.patientNo +
    ' · 就诊号 ' +
    row.patient
  if (action) {
    const start = action === '开始任务'
    const fields: Field[] = cancel
      ? [textField('reason', '原因')]
      : start
        ? []
        : [
            timeField('performedAt', task ? '完成时间' : '执行时间'),
            textField('result', task ? '完成情况' : '执行结果'),
          ]
    if (canExecute)
      fields.push(textField('exception', '异常情况（如有请填写）', true), {
        name: 'verify',
        label: '核对患者及医嘱',
        options: [{ value: '', label: '请核对后确认' }, '已核对患者身份、就诊号与医嘱内容'],
      })
    return (
      <Editor
        title={action}
        close={() => setAction('')}
        fields={fields}
        description={label + '。' + row.content}
        button={'确认' + action}
        submit={async (f) => {
          const base = { expectedVersion: row.version }
          const path = '/' + resource + '/' + row.id
          const result = {
            result: f.result,
            performedAt: f.performedAt ? instant(f.performedAt) : undefined,
          }
          if (canExecute)
            await save(
              path + '/executions',
              'POST',
              {
                ...base,
                ...result,
                exception: f.exception,
                executionUnitId: row.id,
                encounter: row.patient,
              },
              '医嘱执行结果已登记',
            )
          else
            await save(
              path,
              'PATCH',
              cancel
                ? { ...base, reason: f.reason }
                : start
                  ? { ...base, action: 'start' }
                  : { ...base, ...result, action: 'finish' },
              action + '成功',
            )
          close()
        }}
      />
    )
  }
  const button = (name: string) => (
    <button className="primary" onClick={() => setAction(name)}>
      {name}
    </button>
  )
  return (
    <Modal title="记录详情" close={close}>
      {user.role === '医生' && resource === 'exam-requests' && row.status === '已出报告' && (
        <ReportFile id={row.id} version={row.version} hasFile={row.hasFile} />
      )}
      <p className="summary">{label}</p>
      <div className="task-detail clinical-detail">
        <dl>
          <dt>状态</dt>
          <dd>
            <Badge value={row.status} />
          </dd>
          {row.bill && (
            <>
              <dt>费用</dt>
              <dd>
                {row.bill.status} · {money(row.bill.amount)} · {row.bill.number}
                {row.bill.lines.map((i, n) => (
                  <div key={n}>
                    {i.name} {money(i.price)} × {i.quantity}
                    {i.unit}
                  </div>
                ))}
              </dd>
            </>
          )}
          {row.pickup && (
            <>
              <dt>取药进度</dt>
              <dd>{row.pickup}</dd>
            </>
          )}
          <dt>内容</dt>
          <dd>{row.content}</dd>
          {row.medicines.map((m, i) => (
            <Fragment key={i}>
              <dt>药品 {i + 1}</dt>
              <dd>
                {m.medicine} × {m.quantity}
                <br />
                {m.directions}
              </dd>
            </Fragment>
          ))}
          {Object.entries(row.details).map(
            ([k, v]) =>
              v !== '' && (
                <Fragment key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </Fragment>
              ),
          )}
          <dt>登记人</dt>
          <dd>
            {row.author} · {displayTime(row.createdAt)}
          </dd>
          {row.assignee && (
            <>
              <dt>{task ? '责任护士' : '接班护士'}</dt>
              <dd>{row.assignee}</dd>
            </>
          )}
          {row.time !== row.createdAt && (
            <>
              <dt>{task ? '计划时间' : '发生时间'}</dt>
              <dd>{displayTime(row.time)}</dd>
            </>
          )}
          {row.executor && (
            <>
              <dt>执行护士</dt>
              <dd>{row.executor}</dd>
            </>
          )}
          {row.finishedAt && (
            <>
              <dt>处理时间</dt>
              <dd>{displayTime(row.finishedAt)}</dd>
            </>
          )}
          {row.result && (
            <>
              <dt>
                {row.executor || task || ['报告待出', '已出报告'].includes(row.status)
                  ? '执行结果'
                  : '原因'}
              </dt>
              <dd>{row.result}</dd>
            </>
          )}
          {row.exception && (
            <>
              <dt>执行异常</dt>
              <dd role="alert">{row.exception}</dd>
            </>
          )}
        </dl>
      </div>
      <div className="task-actions">
        {resource === 'exam-requests' && ['报告待出', '已出报告'].includes(row.status) && (
          <Action
            name={row.status === '报告待出' ? '发布报告' : '撤回报告'}
            description={label + ' · ' + row.content}
            path="report"
            body={{
              id: row.id,
              expectedVersion: row.version,
              action: row.status === '报告待出' ? '发布' : '撤回',
            }}
            fields={[
              {
                name: 'text',
                type: 'textarea',
                label: row.status === '报告待出' ? '报告正文' : '撤回原因',
              },
            ]}
            done={close}
          />
        )}
        {cancel && button(cancel)}
        {canExecute && button('登记执行')}
        {task && row.status === '待执行' && button('开始任务')}
        {task && ['待执行', '进行中'].includes(row.status) && button('完成任务')}
      </div>
    </Modal>
  )
}

export function ClinicalList({
  resource,
  patient,
  embedded = false,
}: {
  resource: Resource
  patient?: Patient
  embedded?: boolean
}) {
  const { page, user } = useHospital()
  const [revision, refresh] = useState(0)
  const [keyword, search] = useState('')
  const [day, setDay] = useState('')
  const execute = user.role === '护士' && resource === 'orders'
  const [status, setStatus] = useState(execute ? '待执行' : '')
  const [creating, create] = useState(false)
  const [detail, show] = useState<Entry>()
  const { rows, value, remote, error, loading } = useList<
    Entry,
    { counts: Record<string, number> }
  >('/clinical/' + resource, { keyword, day, status, encounter: patient?.id ?? '' }, revision)
  const counts = value?.counts
  const task = resource === 'nursing-tasks'
  const action = !execute && (
    <button className="primary" onClick={() => create(true)}>
      <Plus size={18} />
      {titles[resource]}
    </button>
  )
  return (
    <>
      {!patient && !embedded && <Title action={action}>{page}</Title>}
      {task && (
        <Metrics
          items={[
            ['待执行', counts?.待执行 ?? 0, ClipboardList, 'orange'],
            ['进行中', counts?.进行中 ?? 0, Clock3, 'blue'],
            ['已完成', counts?.已完成 ?? 0, CircleCheckBig, 'teal'],
          ]}
        />
      )}
      <section className={patient ? 'clinical-entries' : 'panel clinical-entries'}>
        <div className="filters">
          <SearchBox
            value={keyword}
            onChange={search}
            placeholder={patient ? '搜索内容' : '搜索姓名、就诊号或内容'}
          />
          {statuses[resource] && (
            <Filter label="全部状态" value={status} set={setStatus} items={statuses[resource]} />
          )}
          {!patient && (
            <label>
              {task ? '计划日期' : '记录日期'}{' '}
              <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
            </label>
          )}
          <button className="secondary" onClick={() => refresh((v) => v + 1)}>
            <RefreshCw size={16} />
            刷新
          </button>
          {(patient || embedded) && action}
        </div>
        {error || loading ? (
          <Empty text={error || '正在读取记录…'} />
        ) : (
          <Table
            remote={remote}
            columns={[
              ...(patient ? [] : ['患者', '就诊号']),
              task ? '计划时间' : '时间',
              '内容',
              '登记人',
              '状态',
              '操作',
            ]}
            rows={rows.map((row) => ({
              id: row.id,
              cells: [
                ...(patient ? [] : [row.name, row.patient]),
                displayTime(row.time),
                <span key="content" className="truncate-cell" title={row.content}>
                  {row.content}
                </span>,
                row.author,
                <div key="status">
                  <Badge value={row.status} />
                  {row.bill && (
                    <div>
                      {money(row.bill.amount)} · {row.bill.status}
                    </div>
                  )}
                </div>,
                <button key="open" className="link" onClick={() => show(row)}>
                  {(execute || task) && row.status === '待执行' ? '查看并处理' : '查看详情'}
                </button>,
              ],
            }))}
          />
        )}
      </section>
      {creating && (
        <NewEntry
          resource={resource}
          patient={patient}
          close={() => {
            create(false)
            setDay('')
            search('')
            setStatus('')
          }}
        />
      )}
      {detail && <EntryDialog row={detail} resource={resource} close={() => show(undefined)} />}
    </>
  )
}
