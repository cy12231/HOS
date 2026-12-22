import { Workload } from './workload'
import { Consultations } from './consultations'
import { Fragment, useState } from 'react'
import { CircleUserRound, RefreshCw } from 'lucide-react'
import { useHospital, type Patient } from './model'
import { useList, useQuery } from './api'
import { Badge, Empty, Modal, SearchBox, Table, Title } from './ui'
import { Patients } from './department'
import { ClinicalList } from './clinical-list'
import { displayTime, useClinicalWrite, type Resource } from './clinical-form'

import Slots from './slots'
import { Action } from './outpatient'
const resources: Record<string, Resource> = {
  医嘱管理: 'orders',
  检查检验: 'exam-requests',
  处方管理: 'prescriptions',
}
const labels = {
  complaint: '主诉',
  present: '现病史',
  past: '既往史',
  allergies: '过敏史',
  diagnosis: '诊断',
  note: '诊疗记录',
  reason: '修改原因',
}
type Notes = Record<keyof typeof labels, string>
type Revision = Notes & {
  publication?: string
  version: number
  submitted: boolean
  author: string
  createdAt: string
}
type Draft = { expectedVersion: number; values: Notes }
const keys = Object.keys(labels) as (keyof Notes)[]
const state = (r: Revision) => r.publication ?? (r.submitted ? '已提交' : '草稿')

function Chart({
  patient,
  draft,
  update,
}: {
  patient: Patient
  draft?: Draft
  update: (d?: Draft) => void
}) {
  const path = '/encounters/' + patient.id + '/records'
  const [refresh, reload] = useState(0)
  const { value, error } = useQuery<{ items: Revision[]; version: number }>(path, refresh)
  const [history, show] = useState<Revision>()
  const [problem, warn] = useState('')
  const [busy, setBusy] = useState(false)
  const save = useClinicalWrite()
  if (!value) return <Empty text={error || '正在读取病历…'} />
  const latest = value.items[0]
  const signed = value.items.some((v) => v.submitted)
  const expectedVersion = draft?.expectedVersion ?? value.version
  const notes =
    draft?.values ??
    (Object.fromEntries(keys.map((k) => [k, k === 'reason' ? '' : (latest?.[k] ?? '')])) as Notes)
  async function submit(submitted: boolean) {
    if (busy) return
    setBusy(true)
    warn('')
    try {
      await save(
        path,
        'POST',
        { ...notes, expectedVersion, submitted },
        submitted ? '病历已提交' : '草稿已保存',
      )
      update()
    } catch (e) {
      warn(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }
  const conflict = expectedVersion !== value.version
  return (
    <>
      <div className="row between chart-header">
        <strong>
          {latest ? '第 ' + latest.version + ' 版 · ' + state(latest) : '新建门诊病历'}
        </strong>
        <button className="link" disabled={busy} onClick={() => reload((n) => n + 1)}>
          <RefreshCw size={15} />
          核对最新版本
        </button>
      </div>
      <div className="notes">
        {keys.map((k) =>
          k === 'reason' && !signed ? null : (
            <label key={k}>
              {labels[k]}
              <textarea
                rows={k === 'present' || k === 'note' ? 3 : 2}
                maxLength={k === 'reason' ? 300 : 2000}
                placeholder={
                  k === 'reason'
                    ? '修订已提交的病历时必填'
                    : k === 'diagnosis' || k === 'complaint'
                      ? '提交病历时必填'
                      : '请输入' + labels[k]
                }
                value={notes[k]}
                disabled={busy}
                onChange={(e) =>
                  update({ expectedVersion, values: { ...notes, [k]: e.target.value } })
                }
              />
            </label>
          ),
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {conflict && (
        <p role="alert">病历已有更新。请先保留需要的内容，再放弃本地修改并核对最新版本。</p>
      )}
      <div className="row chart-actions">
        {latest?.submitted && !draft && latest.publication !== '已撤回' && (
          <Action
            name={latest.publication ? '撤回病历' : '发布病历'}
            path="record"
            description={
              latest.publication
                ? '撤回后停止展示此版本。'
                : '仅发布当前版本的主诉、诊断和诊疗记录，请先核对可见内容。'
            }
            fields={latest.publication ? [{ name: 'reason', label: '撤回原因' }] : []}
            body={{
              action: latest.publication ? '撤回' : '发布',
              number: patient.id,
              version: latest.version,
            }}
          />
        )}
        {draft && (
          <button
            className="link"
            disabled={busy}
            onClick={() => {
              if (window.confirm('确定放弃本次尚未保存的内容？')) {
                update()
                warn('')
              }
            }}
          >
            放弃本地修改
          </button>
        )}
        <button className="secondary" disabled={busy || conflict} onClick={() => submit(false)}>
          保存草稿
        </button>
        <button className="primary" disabled={busy || conflict} onClick={() => submit(true)}>
          {signed ? '提交修订' : '提交病历'}
        </button>
      </div>
      {latest && (
        <>
          <h3>病历版本记录</h3>
          <Table
            columns={['版本', '时间', '医生', '状态', '操作']}
            rows={value.items.map((v) => ({
              id: String(v.version),
              cells: [
                v.version,
                displayTime(v.createdAt),
                v.author,
                <Badge key="state" value={state(v)} />,
                <button key="open" className="link" onClick={() => show(v)}>
                  查看
                </button>,
              ],
            }))}
          />
        </>
      )}
      {history && (
        <Modal
          title={'病历第 ' + history.version + ' 版 · ' + state(history)}
          close={() => show(undefined)}
        >
          <p className="summary">
            {patient.name} · 就诊号 {patient.id} · {history.author} ·{' '}
            {displayTime(history.createdAt)}
          </p>
          <div className="task-detail clinical-detail">
            <dl>
              {keys.map((k) => (
                <Fragment key={k}>
                  <dt>{labels[k]}</dt>
                  <dd>{history[k] || '未填写'}</dd>
                </Fragment>
              ))}
            </dl>
          </div>
        </Modal>
      )}
    </>
  )
}

function Clinic() {
  const { page, allowed, data } = useHospital()
  const [seen, setSeen] = useState(page === '电子病历')
  const [keyword, search] = useState('')
  const [day, setDay] = useState(data.businessDay)
  const [revision, refresh] = useState(0)
  const [selected, select] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({})
  const [tab, switchTab] = useState('')
  const [problem, warn] = useState('')
  const [busy, setBusy] = useState(false)
  const save = useClinicalWrite()
  const { rows, remote, error, loading } = useList<Patient>(
    '/patients',
    { view: 'queue', keyword, from: day, to: day, status: seen ? '已接诊' : '候诊中' },
    revision,
  )
  const patient = rows.find((p) => p.id === selected) ?? rows[0]
  const tabs = ['电子病历', ...Object.keys(resources)].filter(allowed)
  const active = tabs.includes(tab) ? tab : tabs[0]
  async function start(p: Patient) {
    if (busy) return
    warn('')
    setBusy(true)
    try {
      await save('/encounters/' + p.id + '/start', 'POST', {}, '已接诊 ' + p.name)
      search(p.id)
      setSeen(true)
      select(p.id)
    } catch (e) {
      warn(e instanceof Error ? e.message : '接诊失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Title>{page}</Title>
      {page === '接诊工作台' && <Workload />}
      <div className="clinic">
        <section className="panel queue" inert={busy}>
          <div className="row between chart-header">
            <h2>就诊列表</h2>
            <button
              className="link"
              onClick={() => {
                warn('')
                refresh((n) => n + 1)
              }}
            >
              <RefreshCw size={16} />
              刷新
            </button>
          </div>
          {allowed('患者档案') && (
            <input
              className="queue-day"
              type="date"
              aria-label="就诊日期"
              value={day}
              onChange={(e) => {
                setDay(e.target.value || data.businessDay)
                search('')
              }}
            />
          )}
          <SearchBox value={keyword} onChange={search} placeholder="姓名、患者号或就诊号" />
          <div className="segmented">
            {['候诊中', '已接诊'].map((s, i) => (
              <button
                key={s}
                className={seen === !!i ? 'active' : ''}
                onClick={() => {
                  setSeen(!!i)
                  search('')
                  warn('')
                }}
              >
                {s}
              </button>
            ))}
          </div>
          {error || loading ? (
            <Empty text={error || '正在加载…'} />
          ) : !rows.length ? (
            <Empty text="当日暂无匹配就诊" />
          ) : (
            rows.map((p) => (
              <button
                className={'queue-row ' + (patient?.id === p.id ? 'chosen' : '')}
                key={p.id}
                onClick={() => {
                  select(p.id)
                  warn('')
                }}
              >
                <CircleUserRound size={19} />
                <strong>{p.name}</strong>
                <span>{p.queueNo ? p.queueNo + ' 号' : p.id}</span>
                <small>{p.time}</small>
              </button>
            ))
          )}
          <div className="row between chart-header">
            <button
              className="link"
              disabled={remote.page <= 1}
              onClick={() => remote.turn(remote.page - 1)}
            >
              上一页
            </button>
            <span>共 {remote.total} 条</span>
            <button
              className="link"
              disabled={remote.page * Math.max(1, Number(data.settings.每页条数)) >= remote.total}
              onClick={() => remote.turn(remote.page + 1)}
            >
              下一页
            </button>
          </div>
        </section>
        <section className="panel visit">
          {!patient ? (
            <Empty text="请从就诊列表选择患者" />
          ) : (
            <>
              <div className="patient-head">
                <CircleUserRound size={28} />
                <strong>{patient.name}</strong>
                {patient.sex} · {patient.age === null ? '年龄未填' : patient.age + ' 岁'}
                <span>
                  患者号 {patient.patientNo} · 就诊号 {patient.id}
                </span>
              </div>
              <div className="row chart-header">
                {patient.day} {patient.time} · {patient.doctorName} · {patient.care}
                {patient.acceptedAt && ' · 接诊于 ' + displayTime(patient.acceptedAt)}
              </div>
              <div className="filters">
                {patient.registrationNo && (
                  <span>
                    {patient.feeName} · {patient.payment} · {patient.queueNo} 号
                  </span>
                )}
                {patient.seen && (
                  <Consultations
                    key={patient.id}
                    number={patient.id}
                    finished={!!patient.finishedAt}
                  />
                )}
                {!patient.seen ? (
                  <>
                    <Action
                      name={patient.calledAt ? '重新叫号' : '叫号'}
                      path="encounter"
                      description={'请确认叫号 · ' + patient.name + ' · ' + patient.id}
                      body={{ action: '叫号', number: patient.id }}
                    />
                    {patient.registrationNo && (
                      <Action
                        name="确认退号"
                        path="encounter"
                        body={{ number: patient.id, action: '退号' }}
                        fields={[{ name: 'reason', label: '退号原因' }]}
                        description="确认后退出候诊并登记退号，已付款项转入待退款。"
                      />
                    )}
                  </>
                ) : patient.finishedAt ? (
                  <Badge value="已完成" />
                ) : (
                  <Action
                    name="完成就诊"
                    path="encounter"
                    body={{ action: '完成', number: patient.id }}
                    description="结束后不可继续开单。请先确认本次诊疗记录已保存。"
                  />
                )}
              </div>
              {!patient.seen ? (
                <>
                  {problem && <p role="alert">{problem}</p>}
                  <button className="primary" disabled={busy} onClick={() => start(patient)}>
                    {busy ? '正在接诊…' : '开始接诊'}
                  </button>
                </>
              ) : (
                <>
                  <div className="tabs">
                    {tabs.map((name) => (
                      <button
                        key={name}
                        className={name === active ? 'active' : ''}
                        onClick={() => switchTab(name)}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  {active === '电子病历' ? (
                    <Chart
                      key={patient.id}
                      patient={patient}
                      draft={drafts[patient.id]}
                      update={(d) => setDrafts((prev) => ({ ...prev, [patient.id]: d }))}
                    />
                  ) : active ? (
                    <ClinicalList
                      key={patient.id + active}
                      resource={resources[active]!}
                      patient={patient}
                    />
                  ) : (
                    <Empty text="暂无可用操作" />
                  )}
                </>
              )}
            </>
          )}
        </section>
      </div>
    </>
  )
}
function Diagnoses() {
  const { value, error } = useQuery<
    {
      id: string
      patient: string
      number: string
      diagnosis: string
      version: number
      submitted: boolean
    }[]
  >('/outpatient/diagnoses')
  const { go, allowed } = useHospital()
  return (
    <>
      <Title
        action={
          allowed('电子病历') ? (
            <button className="primary" onClick={() => go('电子病历')}>
              维护病历及诊断
            </button>
          ) : null
        }
      >
        诊断管理
      </Title>
      <section className="panel">
        <h2>最近诊断 · 本科本人接诊</h2>
        {value ? (
          <Table
            columns={['就诊号', '患者', '最新诊断', '版本', '状态']}
            rows={value.map((d) => ({
              id: d.id,
              cells: [
                d.number,
                d.patient,
                d.diagnosis || '未填写',
                d.version,
                d.submitted ? '已提交' : '草稿',
              ],
            }))}
          />
        ) : (
          <Empty text={error || '正在加载…'} />
        )}
      </section>
    </>
  )
}
export default function Doctor() {
  const { page } = useHospital()
  if (page === '我的出诊') return <Slots />
  if (page === '诊断管理') return <Diagnoses />
  if (page === '患者档案') return <Patients />
  if (resources[page]) return <ClinicalList resource={resources[page]} />
  return <Clinic />
}
