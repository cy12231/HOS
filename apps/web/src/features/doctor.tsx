import { useState } from 'react'
import { CircleUserRound, Plus } from 'lucide-react'
import { clock, uid, useHospital, type Patient, type Entry } from './model'
import { Badge, Editor, Empty, Modal, SearchBox, Table, Title } from './ui'
import { Patients } from './department'

const clinicalPages: Record<string, string> = {
  医嘱管理: '医嘱',
  检查检验: '检查检验',
  处方管理: '处方',
}
const noteFields = ['主诉', '现病史', '既往史', '过敏史', '诊断']

function Orders({ kind, patient }: { kind: string; patient?: Patient }) {
  const { data, entries, person, patients, user, commit } = useHospital()
  const [open, setOpen] = useState(false)
  const [cancel, setCancel] = useState<Entry | null>(null)
  const [query, search] = useState('')
  const list = entries.filter((e) => e.kind === kind && (!patient || e.patient === patient.id))
  const name = (id: string) => patients.find((p) => p.id === id)?.name ?? ''
  const action = kind === '检查检验' ? '提交申请' : '开具' + kind
  const button = (
    <button className="primary" onClick={() => setOpen(true)} disabled={!patients.length}>
      <Plus />
      {action}
    </button>
  )
  return (
    <>
      {!patient && (
        <Title action={button}>{kind === '检查检验' ? '检查检验申请' : kind + '管理'}</Title>
      )}
      <section className={patient ? '' : 'panel'}>
        <div className="filters">
          <SearchBox value={query} onChange={search} placeholder="搜索患者或内容" />
          {patient && button}
        </div>
        <Table
          key={query}
          columns={['患者', '内容', '时间', '状态', kind === '医嘱' ? '执行情况' : '开具人']}
          rows={list
            .filter((e) => (name(e.patient) + e.content).includes(query.trim()))
            .map((e) => ({
              id: e.id,
              cells: [
                name(e.patient),
                <span className="long" key="body">
                  {e.content}
                </span>,
                e.time,
                <Badge key="status" value={e.status} />,
                kind !== '医嘱' ? (
                  person(e.author)
                ) : e.status === '待执行' ? (
                  <button key="cancel" className="link danger" onClick={() => setCancel(e)}>
                    停止医嘱
                  </button>
                ) : (
                  <span key="result" className="long">
                    {e.executor ? person(e.executor) + ' · ' + e.result : '—'}
                  </span>
                ),
              ],
            }))}
        />
      </section>
      {open && (
        <Editor
          title={action}
          close={() => setOpen(false)}
          button={kind === '检查检验' ? '确认申请' : '确认开具'}
          fields={[
            {
              name: '患者',
              options: (patient ? [patient] : patients).map((p) => ({
                value: p.id,
                label: p.name + ' · ' + p.id,
              })),
            },
            {
              name: '内容',
              label: kind === '检查检验' ? '申请项目' : kind + '内容',
              type: 'textarea',
            },
            { name: '备注', optional: true },
          ]}
          submit={(f) => {
            const item: Entry = {
              id: uid(),
              kind,
              patient: f.患者!,
              content: [f.内容, f.备注].filter(Boolean).join(' · '),
              author: user.id,
              time: clock(),
              status: kind === '医嘱' ? '待执行' : kind === '处方' ? '已开具' : '已申请',
            }
            commit({ entries: [item, ...data.entries] }, kind + '已提交')
            search('')
          }}
        />
      )}
      {cancel && (
        <Modal title="停止医嘱" close={() => setCancel(null)}>
          <p>确认停止{name(cancel.patient)}的医嘱吗？</p>
          <div className="summary">{cancel.content}</div>
          <footer>
            <button className="secondary" onClick={() => setCancel(null)}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => {
                commit(
                  {
                    entries: data.entries.map((e) =>
                      e.id === cancel.id && e.status === '待执行' ? { ...e, status: '已停止' } : e,
                    ),
                  },
                  '医嘱已停止',
                )
                setCancel(null)
              }}
            >
              确认停止
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}

function Visit({ patient, afterSubmit }: { patient: Patient; afterSubmit: () => void }) {
  const { data, commit, allowed, notify } = useHospital()
  const [tab, setTab] = useState('门诊病历')
  const [values, setValues] = useState(patient.draft ?? patient.record)
  const tabs = [
    ...(allowed('电子病历') ? ['门诊病历', '诊断'] : []),
    ...Object.keys(clinicalPages)
      .filter(allowed)
      .map((p) => clinicalPages[p]!),
  ]
  const active = tabs.includes(tab) ? tab : tabs[0]
  function save(submit: boolean) {
    if (submit && !values.主诉?.trim()) return notify('请填写主诉')
    const updated = submit
      ? { ...patient, record: values, draft: undefined, seen: true }
      : { ...patient, draft: values }
    commit(
      { patients: data.patients.map((p) => (p.id === patient.id ? updated : p)) },
      submit ? '病历已提交' : '草稿已保存',
    )
    if (submit) afterSubmit()
  }
  const fields = active === '诊断' ? ['诊断'] : noteFields.slice(0, 4)
  return (
    <section className="panel visit">
      <div className="patient-head">
        <CircleUserRound size={42} />
        <strong>{patient.name}</strong>
        {patient.sex} {patient.age}岁<span>就诊号 {patient.id}</span>
      </div>
      <div className="tabs">
        {tabs.map((t) => (
          <button key={t} onClick={() => setTab(t)} className={t === active ? 'active' : ''}>
            {t}
          </button>
        ))}
      </div>
      {!active ? (
        <Empty text="当前账号暂无可用诊疗功能" />
      ) : active === '门诊病历' || active === '诊断' ? (
        <>
          <div className="notes">
            {fields.map((k) => (
              <label key={k}>
                {k}
                <textarea
                  placeholder={'请输入' + k}
                  rows={k === '现病史' || k === '诊断' ? 4 : 2}
                  maxLength={1000}
                  value={values[k] ?? ''}
                  onChange={(e) => setValues({ ...values, [k]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <footer>
            <button className="secondary" onClick={() => save(false)}>
              保存草稿
            </button>
            <button className="primary" onClick={() => save(true)}>
              提交病历
            </button>
          </footer>
        </>
      ) : (
        <Orders key={active} kind={active} patient={patient} />
      )}
    </section>
  )
}

export default function Doctor() {
  const { page, patients } = useHospital()
  const [query, search] = useState('')
  const [seen, setSeen] = useState(page === '电子病历')
  const [id, select] = useState('')
  if (page === '患者档案') return <Patients />
  if (clinicalPages[page]) return <Orders kind={clinicalPages[page]} />
  const queue = patients.filter((p) => p.seen === seen && (p.name + p.id).includes(query.trim()))
  const current = queue.find((p) => p.id === id) ?? queue[0]
  return (
    <>
      <Title>{page}</Title>
      <div className="clinic">
        <section className="panel queue">
          <h2>今日患者</h2>
          <SearchBox value={query} onChange={search} placeholder="搜索患者" />
          <div className="segmented">
            {['候诊中', '已接诊'].map((label, i) => (
              <button
                key={label}
                className={Number(seen) === i ? 'active' : ''}
                onClick={() => {
                  setSeen(!!i)
                  select('')
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {queue.map((p, i) => (
            <button
              className={'queue-row ' + (p.id === current?.id ? 'chosen' : '')}
              key={p.id}
              onClick={() => select(p.id)}
            >
              <small>{String(i + 1).padStart(2, '0')}</small>
              <strong>{p.name}</strong>
              <span>
                {p.sex} {p.age}岁
              </span>
              {p.draft ? '草稿' : p.time}
            </button>
          ))}
          {!queue.length && <Empty />}
        </section>
        {current ? (
          <Visit
            key={current.id}
            patient={current}
            afterSubmit={() => {
              setSeen(true)
              select(current.id)
            }}
          />
        ) : (
          <section className="panel">
            <Empty text="请选择患者" />
          </section>
        )}
      </div>
    </>
  )
}
