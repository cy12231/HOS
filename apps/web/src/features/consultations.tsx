import { useState } from 'react'
import { request, useQuery } from './api'
import { useHospital } from './model'
import { useClinicalWrite } from './clinical-form'
import { Action, money, type Price } from './outpatient'
import { Modal, Table } from './ui'

type Charge = {
  id: string
  number: string
  amount: number
  reason?: string
  status: string
  lines: { name: string; quantity: number; unit: string }[]
}
export function Consultations({ number, finished }: { number: string; finished: boolean }) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<Charge[]>()
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  const [code, pick] = useState('')
  const [quantity, setCount] = useState('1')
  const { data } = useHospital()
  const { value, error: catalogError } = useQuery<Price[]>(
    open && !finished ? '/outpatient/catalog' : '',
  )
  const save = useClinicalWrite()
  const items = value?.filter((i) => i.kind === '诊疗费') ?? []
  const item = items.find((i) => i.code === code)
  async function reload() {
    fail('')
    try {
      setList(await request<Charge[]>('/outpatient/consultations', data, 'POST', { number }))
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <>
      <button
        className="secondary"
        onClick={() => {
          setOpen(true)
          setList(undefined)
          void reload()
        }}
      >
        诊疗费
      </button>
      {open && (
        <Modal
          title={'诊疗费 · 就诊号 ' + number}
          close={() => {
            if (!busy) setOpen(false)
          }}
        >
          {!finished && (
            <form
              className="editor"
              onSubmit={async (e) => {
                e.preventDefault()
                if (!item || busy || !list) return
                const amount = money(item.price * Number(quantity))
                if (!confirm('确认开立「' + item.name + '」共 ' + amount + '？')) return
                lock(true)
                try {
                  await save(
                    '/outpatient/actions/consultation',
                    'POST',
                    { number, item: item.code + ':' + item.version, quantity: Number(quantity) },
                    '诊疗费已确认',
                  )
                  pick('')
                  setCount('1')
                  await reload()
                } catch (e) {
                  fail((e as Error).message)
                } finally {
                  lock(false)
                }
              }}
            >
              {value && !items.length ? (
                <p className="summary">暂无启用的诊疗费，请联系管理员配置收费项目。</p>
              ) : (
                <>
                  <label>
                    诊疗项目
                    <select required value={code} onChange={(e) => pick(e.target.value)}>
                      <option value="">请选择诊疗项目</option>
                      {items.map((i) => (
                        <option key={i.code} value={i.code}>
                          {i.name} · {money(i.price)} / {i.unit}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    数量
                    <input
                      required
                      type="number"
                      min={1}
                      max={1000}
                      step={1}
                      value={quantity}
                      onChange={(e) => setCount(e.target.value)}
                    />
                  </label>
                  <button className="primary" disabled={busy || !item || !list}>
                    确认出账 {item && money(item.price * Number(quantity))}
                  </button>
                </>
              )}
            </form>
          )}
          {(error || catalogError) && <p role="alert">{error || catalogError}</p>}
          {list && (
            <Table
              columns={['诊疗项目', '金额', '状态', '操作']}
              rows={list.map((r) => ({
                id: r.id,
                cells: [
                  <>
                    {r.lines.map((i) => i.name + ' × ' + i.quantity + i.unit).join('、')}
                    <small>{r.number}</small>
                  </>,
                  money(r.amount),
                  r.status,
                  r.reason || (
                    <Action
                      name="撤销"
                      path="cancelConsultation"
                      body={{ number, id: r.id }}
                      description="已支付的费用将转为待退款，须另行办理退费。"
                      fields={[{ name: 'reason', label: '撤销原因' }]}
                      done={() => void reload()}
                    />
                  ),
                ],
              }))}
            />
          )}
        </Modal>
      )}
    </>
  )
}
