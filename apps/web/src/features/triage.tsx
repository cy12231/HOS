import { useState, useEffect } from 'react'
import { useHospital } from './model'
import { useQuery, request } from './api'
import { Action } from './outpatient'
import { Badge, Empty, Table, Title } from './ui'
type Row = {
  id: string
  number: string
  time: string
  room: string
  name: string
  doctor: string
  queue?: number
  payment: string
  status: string
}
export function Triage({ embedded = false }: { embedded?: boolean }) {
  const { data, page } = useHospital()
  const search = page === '患者报到'
  const [input, change] = useState('')
  const [term, set] = useState('')
  const [refresh, reload] = useState(0)
  const [result, show] = useState<{ items?: Row[]; error?: string }>({})
  useEffect(() => {
    if (search && !term) return
    const abort = new AbortController()
    show({})
    request<Row[]>('/outpatient/search', data, 'POST', { number: term }, abort.signal)
      .then((items) => {
        if (!abort.signal.aborted) show({ items })
      })
      .catch((e) => {
        if (!abort.signal.aborted) show({ error: e.message })
      })
    return () => abort.abort()
  }, [term, data, refresh, search])
  return (
    <>
      {!embedded && <Title>{page}</Title>}
      <section className="panel">
        <div className="row between">
          <h2>{search ? '核验当日挂号' : page === '科室患者' ? '今日挂号' : '当前候诊'}</h2>
          {!search && (
            <button className="secondary" onClick={() => reload((n) => n + 1)}>
              刷新
            </button>
          )}
        </div>
        {search && (
          <form
            className="filters"
            onSubmit={(e) => {
              e.preventDefault()
              set(input.trim())
              reload((n) => n + 1)
            }}
          >
            <input
              required
              placeholder="完整患者号或挂号编号"
              value={input}
              onChange={(e) => {
                change(e.target.value)
                set('')
              }}
            />
            <button disabled={!input.trim()} className="primary">
              查询挂号
            </button>
          </form>
        )}
        {search && !term ? (
          <Empty text="请先核对患者身份并查询挂号" />
        ) : result.items ? (
          <Table
            columns={[
              '挂号编号',
              '姓名',
              '出诊医生',
              '时段 / 诊室',
              '缴费',
              '排队号',
              '状态',
              ...(search ? ['操作'] : []),
            ]}
            rows={result.items.map((r) => ({
              id: r.id,
              cells: [
                r.number,
                r.name,
                r.doctor,
                r.time + ' · ' + r.room,
                r.payment ?? '未关联',
                r.queue ?? '—',
                <Badge value={r.status} key="status" />,
                ...(search
                  ? [
                      r.status === '待就诊' ? (
                        <Action
                          name="确认报到"
                          key="check"
                          path="checkin"
                          body={{ id: r.id, number: term }}
                          description={
                            '请核对 ' + r.name + ' 的挂号 ' + r.number + '，确认患者已到院。'
                          }
                        />
                      ) : (
                        '—'
                      ),
                    ]
                  : []),
              ],
            }))}
          />
        ) : (
          <Empty text={result.error || '正在查询…'} />
        )}
      </section>
    </>
  )
}
type Exam = {
  status: string
  id: string
  version: number
  content: string
  encounter: { number: string; patient: { name: string } }
  bill?: { status: string }
}
export function Exams() {
  const { value, error } = useQuery<Exam[]>('/outpatient/exams')
  return (
    <section className="panel">
      <h2>待执行检查检验</h2>
      {value ? (
        <Table
          columns={['就诊号', '患者', '项目', '进度', '缴费状态', '操作']}
          rows={value.map((i) => ({
            id: i.id,
            cells: [
              i.encounter.number,
              i.encounter.patient.name,
              i.content,
              i.status,
              i.bill?.status ?? '未计费',
              <Action
                name={i.status === '已申请' ? '开始检查' : '登记执行'}
                key={i.id + i.version}
                path="exam"
                body={{
                  id: i.id,
                  action: i.status === '已申请' ? '开始' : '执行',
                  expectedVersion: i.version,
                }}
                description={i.encounter.patient.name + ' · ' + i.content}
                fields={
                  i.status === '已申请'
                    ? []
                    : [{ name: 'text', label: '执行结果', type: 'textarea' }]
                }
              />,
            ],
          }))}
        />
      ) : (
        <Empty text={error || '正在查询…'} />
      )}
    </section>
  )
}
