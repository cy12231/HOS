import { useState, type ReactNode } from 'react'
import { useHospital } from './model'
import { useQuery, request } from './api'
import { useClinicalWrite, displayTime } from './clinical-form'
import { Badge, Editor, Empty, Modal, Table, Title, type Field } from './ui'

export const money = (fen: number) => '¥' + (fen / 100).toFixed(2)
export type Price = {
  id: string
  code: string
  name: string
  kind: string
  price: number
  active: boolean
  unit: string
  version: number
  history: {
    name: string
    price: number
    unit: string
    time: string
    actor: string
    version: number
  }[]
}
const options = ['启用', '停用']
export function Action({
  name,
  path,
  body,
  fields = [],
  description,
  done,
  primary = false,
}: {
  name: string
  path: string
  body: Record<string, unknown>
  fields?: Field[]
  description?: string
  done?: () => void
  primary?: boolean
}) {
  const [open, set] = useState(false)
  const save = useClinicalWrite()
  return (
    <>
      <button className={primary ? 'primary' : 'link'} type="button" onClick={() => set(true)}>
        {name}
      </button>
      {open && (
        <Editor
          title={name}
          description={description || '确认执行「' + name + '」？'}
          close={() => set(false)}
          fields={fields}
          button="确认"
          submit={async (f) => {
            await save(
              path.startsWith('/') ? path : '/outpatient/actions/' + path,
              'POST',
              { ...body, ...f },
              name + '成功',
            )
            done?.()
          }}
        />
      )}
    </>
  )
}
export function OverviewStrip() {
  const { value: v, error } = useQuery<{ patients: number; registrations: number; net?: number }>(
    '/outpatient/summary',
  )
  return (
    <section className="panel">
      <h2>今日门诊</h2>
      {v ? (
        <div className="filters">
          <span>
            患者档案 <b>{v.patients}</b> 份
          </span>
          <span>
            当日挂号 <b>{v.registrations}</b> 笔
          </span>
          {v.net !== undefined && (
            <span>
              模拟实收 <b>{money(v.net)}</b>
            </span>
          )}
        </div>
      ) : (
        error || '正在统计…'
      )}
    </section>
  )
}
export function PricePage() {
  const { value, error } = useQuery<Price[]>('/outpatient/catalog')
  const [edit, set] = useState<Price | null>()
  const [history, show] = useState<Price>()
  const save = useClinicalWrite()
  return (
    <>
      <Title
        action={
          <button className="primary" onClick={() => set(null)}>
            新增项目
          </button>
        }
      >
        收费项目
      </Title>
      <section className="panel">
        {value && !value.some((i) => i.kind === '挂号费' && i.active) && (
          <p className="summary">
            暂无启用的挂号费项目。请新增或启用「挂号费」，科室主任才能创建门诊出诊并发布号源。
          </p>
        )}
        {value ? (
          <Table
            columns={['项目编号', '项目名称', '类别', '单价', '状态', '操作']}
            rows={value.map((i) => ({
              id: i.id,
              cells: [
                i.code,
                i.name,
                i.kind,
                money(i.price) + ' / ' + i.unit,
                i.active ? '启用' : '停用',
                <div className="row" key="actions">
                  <button className="link" onClick={() => set(i)}>
                    编辑
                  </button>
                  <button className="link" onClick={() => show(i)}>
                    历史价格
                  </button>
                </div>,
              ],
            }))}
          />
        ) : (
          <Empty text={error || '正在加载…'} />
        )}
      </section>
      {history && (
        <Modal title={history.name + ' · 历史价格'} close={() => show(undefined)}>
          <Table
            columns={['版本', '生效时间', '单价', '经办工号']}
            rows={history.history.map((h) => ({
              id: String(h.version),
              cells: [h.version, displayTime(h.time), money(h.price) + ' / ' + h.unit, h.actor],
            }))}
          />
        </Modal>
      )}
      {edit !== undefined && (
        <Editor
          title={edit ? '编辑收费项目' : '新增收费项目'}
          close={() => set(undefined)}
          description="已生成的订单保留原价。项目编号、类别创建后不可修改。"
          fields={[
            { name: '编号', value: edit?.code, readOnly: !!edit },
            { name: '名称', value: edit?.name },
            {
              name: '类别',
              options: edit
                ? [edit.kind]
                : ['挂号费', '诊疗费', '检查费', '检验费', '药品费', '护理费'],
            },
            { name: '单位', value: edit?.unit || '次' },
            { name: '单价', label: '单价（元）', value: edit ? (edit.price / 100).toFixed(2) : '' },
            { name: '状态', options, value: edit?.active === false ? '停用' : '启用' },
          ]}
          submit={async (f) => {
            if (!/^\d+(\.\d{1,2})?$/.test(f.单价!)) return '金额最多保留两位小数'
            await save(
              '/outpatient/actions/price',
              'POST',
              {
                code: f.编号,
                name: f.名称,
                kind: f.类别,
                unit: f.单位,
                price: Math.round(Number(f.单价) * 100),
                active: f.状态 === '启用',
                expectedVersion: edit?.version,
              },
              '价目已更新',
            )
          }}
        />
      )}
    </>
  )
}
type Person = { login: string; name: string }
type WindowRow = {
  id: string
  name: string
  version: number
  department: { code: string }
  staff: Person[]
  active: boolean
}
type WindowStaff = { department: { code: string }; user: Person }
function WindowEditor({
  row,
  staff,
  close,
}: {
  row: WindowRow | null
  staff: WindowStaff[]
  close: () => void
}) {
  const { data } = useHospital()
  const save = useClinicalWrite()
  const departments = data.departments.filter((d) => d.active)
  const [dept, setDept] = useState(row?.department.code ?? departments[0]?.id ?? '')
  const [active, setActive] = useState(row?.active ?? true)
  const [selected, select] = useState(row?.staff.map((s) => s.login) ?? [])
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const people = staff.filter((s) => s.department.code === dept).map((s) => s.user)
  const logins = people.filter((p) => selected.includes(p.login)).map((p) => p.login)
  const missing = active && !logins.length
  return (
    <Modal
      title={row ? '配置收费窗口' : '新增收费窗口'}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="handoff"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || missing) return
          const name = String(new FormData(e.currentTarget).get('name') ?? '').trim()
          if (!name) return fail('请填写窗口名称')
          setBusy(true)
          fail('')
          try {
            await save(
              '/outpatient/actions/window',
              'POST',
              { id: row?.id, expectedVersion: row?.version, name, dept, staff: logins, active },
              active ? '窗口已启用，已授权 ' + logins.length + ' 名收费员' : '窗口已停用',
            )
            close()
          } catch (e) {
            fail(e instanceof Error ? e.message : '窗口保存失败')
            setBusy(false)
          }
        }}
      >
        <label>
          窗口名称
          <input required maxLength={50} name="name" defaultValue={row?.name} disabled={busy} />
        </label>
        <label>
          所属科室
          <select
            value={dept}
            disabled={busy}
            required
            onChange={(e) => {
              const id = e.target.value
              setDept(id)
              select(row?.department.code === id ? row.staff.map((p) => p.login) : [])
              fail('')
            }}
          >
            {!departments.some((d) => d.id === dept) && <option value="">请选择启用的科室</option>}
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          状态
          <select
            value={active ? '启用' : '停用'}
            disabled={busy}
            onChange={(e) => setActive(e.target.value === '启用')}
          >
            <option>启用</option>
            <option>停用</option>
          </select>
        </label>
        <fieldset disabled={busy}>
          <legend>授权收费员（已选 {logins.length} 人）</legend>
          {people.length ? (
            <div className="handoff-items">
              {people.map((p) => (
                <label key={p.login}>
                  <input
                    type="checkbox"
                    checked={selected.includes(p.login)}
                    onChange={(e) => {
                      select(
                        e.target.checked
                          ? [...selected, p.login]
                          : selected.filter((id) => id !== p.login),
                      )
                      fail('')
                    }}
                  />
                  {p.name}（工号 {p.login}）
                </label>
              ))}
            </div>
          ) : (
            <p className="summary">
              该科室暂无可选收费员。请先在「用户管理」中确认收费员账号已启用，并已在此科室任职。
            </p>
          )}
          {missing && <p role="alert">启用窗口前请至少勾选一名收费员。暂不授权可先保存为停用。</p>}
          {!active && <p className="summary">停用期间，所选人员无法使用该窗口。</p>}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} className="secondary" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy || missing || !dept}>
            {busy ? '保存中…' : '保存授权'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
export function WindowPage() {
  const { deptName } = useHospital()
  const { value, error } = useQuery<{
    list: WindowRow[]
    staff: WindowStaff[]
  }>('/outpatient/windows')
  const [edit, set] = useState<WindowRow | null>()
  const unassigned = value?.staff.filter(
    ({ user, department }) =>
      !value.list.some(
        (w) =>
          w.active &&
          w.department.code === department.code &&
          w.staff.some((p) => p.login === user.login),
      ),
  )
  return (
    <>
      <Title
        action={
          <button className="primary" onClick={() => set(null)}>
            新增窗口
          </button>
        }
      >
        收费窗口
      </Title>
      {!!unassigned?.length && (
        <div className="summary">
          <b>以下收费员尚未获得对应科室的窗口授权</b>
          <p>
            {unassigned
              .map(
                ({ user, department }) =>
                  deptName(department.code) + ' · ' + user.name + '（' + user.login + '）',
              )
              .join('、')}
          </p>
          点击对应窗口的「配置授权」，勾选收费员并保存。没有窗口时请先新增。
        </div>
      )}
      <section className="panel">
        {value ? (
          <Table
            columns={['窗口', '所属科室', '授权收费员', '状态', '操作']}
            rows={value.list.map((i) => ({
              id: i.id,
              cells: [
                i.name,
                deptName(i.department.code),
                i.staff.length ? (
                  i.staff.map((s) => s.name + '（' + s.login + '）').join('、')
                ) : (
                  <span className="danger">未授权任何人</span>
                ),
                i.active ? '启用' : '停用',
                <button key="edit" className="link" onClick={() => set(i)}>
                  配置授权
                </button>,
              ],
            }))}
          />
        ) : (
          <Empty text={error || '正在加载…'} />
        )}
      </section>
      {value && edit !== undefined && (
        <WindowEditor row={edit} staff={value.staff} close={() => set(undefined)} />
      )}
    </>
  )
}
type Archive = {
  id: string
  number: string
  name: string
  sex: string
  age: number | null
  account?: { version: number; active: boolean }
  history: { id: string; time: string; actor: string; message: string }[]
}
export function Registry() {
  const { data } = useHospital()
  const [result, set] = useState<Archive>()
  const [error, warn] = useState('')
  const [tab, select] = useState('患者档案')
  const [busy, wait] = useState(false)
  return (
    <>
      <Title>患者管理</Title>
      <section className="panel">
        <form
          className="filters"
          onSubmit={async (e) => {
            e.preventDefault()
            wait(true)
            set(undefined)
            warn('')
            try {
              set(
                await request<Archive>('/outpatient/registry', data, 'POST', {
                  patientNo: new FormData(e.currentTarget).get('number'),
                }),
              )
            } catch (e) {
              warn((e as Error).message)
            } finally {
              wait(false)
            }
          }}
        >
          <input
            name="number"
            required
            placeholder="输入完整患者号"
            onChange={() => set(undefined)}
          />
          <button className="primary" disabled={busy}>
            精确查档
          </button>
        </form>
        <div className="tabs">
          {['患者档案', '患者账号', '身份核验记录'].map((s) => (
            <button key={s} className={tab === s ? 'active' : ''} onClick={() => select(s)}>
              {s}
            </button>
          ))}
        </div>
        {!result ? (
          <Empty text={error || (busy ? '查询中…' : '请先按患者号查档')} />
        ) : (
          <>
            <p className="summary">
              {result.number} {result.name} {result.sex}{' '}
              {result.age === null ? '年龄未填' : result.age + ' 岁'}
            </p>
            {tab === '患者档案' ? (
              <Action
                name="登记核验"
                description="请核对档案资料后再登记，无法直接修改或合并档案。"
                path="review"
                body={{ id: result.id }}
                fields={[
                  { name: 'decision', label: '核验结果', options: ['资料已核对', '需人工复核'] },
                ]}
                done={() => set(undefined)}
              />
            ) : tab === '患者账号' ? (
              result.account ? (
                <div className="row">
                  <Badge value={result.account.active ? '启用' : '停用'} />
                  <Action
                    name={result.account.active ? '停用账号' : '启用账号'}
                    path="review"
                    body={{
                      id: result.id,
                      active: !result.account.active,
                      expectedVersion: result.account.version,
                    }}
                    done={() => set(undefined)}
                  />
                </div>
              ) : (
                <Empty text="尚未绑定患者账号" />
              )
            ) : (
              <Table
                columns={['时间', '核验工号', '核验结果']}
                rows={result.history.map((h) => ({
                  id: h.id,
                  cells: [displayTime(h.time), h.actor, h.message],
                }))}
              />
            )}
          </>
        )}
      </section>
    </>
  )
}
type Payment = {
  id: string
  actor: string
  windowName: string
  channel: string
  amount: number
  kind: string
  ticket: string
  bill: { number: string; department: { name: string } }
}
type Finance = {
  payments: Payment[]
  closings: { id: string; actor: string; windowName: string; net: number; time: string }[]
  pending: { number: string; amount: number; status: string; createdAt: string }[]
}
export function FinancePage() {
  const { data } = useHospital()
  const [day, set] = useState(data.businessDay)
  const { value: v, error } = useQuery<Finance>('/outpatient/finance?day=' + day)
  const [tab, select] = useState('科室收入')
  const list = v?.payments ?? [],
    refunds = list.filter((p) => p.kind === '退款')
  const sum = (rows: Payment[]) => rows.reduce((n, p) => n + p.amount, 0)
  const income = sum(list) - sum(refunds)
  const group = (p: Payment) =>
    tab === '科室收入' ? p.bill.department.name : p.actor + ' · ' + p.windowName
  let table: ReactNode
  if (tab === '异常订单')
    table = (
      <Table
        columns={['单号', '创建时间', '金额', '状态']}
        rows={(v?.pending ?? []).map((p) => ({
          id: p.number,
          cells: [p.number, displayTime(p.createdAt), money(p.amount), p.status],
        }))}
      />
    )
  else if (tab === '日结对账')
    table = (
      <Table
        columns={['窗口', '收费员工号', '净额', '日结时间']}
        rows={(v?.closings ?? []).map((p) => ({
          id: p.id,
          cells: [p.windowName, p.actor, money(p.net), displayTime(p.time)],
        }))}
      />
    )
  else if (tab === '退费记录')
    table = (
      <Table
        columns={['原单号', '模拟凭证', '渠道', '金额', '经办人']}
        rows={refunds.map((p) => ({
          id: p.id,
          cells: [p.bill.number, p.ticket, p.channel, money(p.amount), p.actor],
        }))}
      />
    )
  else
    table = (
      <Table
        columns={[
          tab === '科室收入' ? '科室' : '工号及窗口',
          '收费笔数',
          '收费金额',
          '退费金额',
          '实收净额',
        ]}
        rows={[...new Set(list.map(group))].map((id) => {
          const rows = list.filter((p) => group(p) === id),
            back = rows.filter((p) => p.kind === '退款')
          return {
            id,
            cells: [
              id,
              rows.length - back.length,
              money(sum(rows) - sum(back)),
              money(sum(back)),
              money(sum(rows) - 2 * sum(back)),
            ],
          }
        })}
      />
    )
  return (
    <>
      <Title
        action={
          <input
            type="date"
            aria-label="营业日"
            value={day}
            onChange={(e) => set(e.target.value || data.businessDay)}
          />
        }
      >
        财务监管
      </Title>
      <section className="panel">
        {v ? (
          <>
            <h2>全院模拟交易 · {day}</h2>
            <div className="filters">
              <span>
                收费 <b>{money(income)}</b>
              </span>
              <span>
                退费 <b>{money(sum(refunds))}</b>
              </span>
              <span>
                实收 <b>{money(income - sum(refunds))}</b>
              </span>
            </div>
            <div className="tabs">
              {['科室收入', '收费员统计', '退费记录', '日结对账', '异常订单'].map((s) => (
                <button key={s} className={tab === s ? 'active' : ''} onClick={() => select(s)}>
                  {s}
                </button>
              ))}
            </div>
            {tab === '异常订单' && (
              <p className="summary">显示全部尚未处理的异常订单，不限营业日。</p>
            )}
            {table}
          </>
        ) : (
          <Empty text={error || '正在读取…'} />
        )}
      </section>
    </>
  )
}
export function Config() {
  const { value: v, error } = useQuery<{
    version: number
    changes: { actor: string; time: string; target: string }[]
    holdMinutes: number
    checkInMinutes: number
  }>('/outpatient/config')
  const [edit, set] = useState(false)
  const save = useClinicalWrite()
  return (
    <section className="panel">
      <div className="row between">
        <h2>门诊与结算参数</h2>
        <button className="secondary" onClick={() => set(true)}>
          编辑
        </button>
      </div>
      {v ? (
        <>
          <p className="check-row">
            提前报到 <b>{v.checkInMinutes} 分钟</b>
          </p>
          <p className="check-row">
            挂号占号 <b>{v.holdMinutes} 分钟</b>
          </p>
          <p className="check-row">
            支付及退费 <b>仅模拟 · 原路退回</b>
          </p>
          <h3>最近参数变更</h3>
          {v.changes.length ? (
            v.changes.map((x, i) => (
              <p className="check-row" key={i}>
                {x.target} · 工号 {x.actor} ·{' '}
                {new Date(x.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
              </p>
            ))
          ) : (
            <p>暂无变更记录</p>
          )}
          {edit && (
            <Editor
              title="门诊参数"
              close={() => set(false)}
              fields={[
                { name: '提前报到分钟数', type: 'number', value: String(v.checkInMinutes) },
                { name: '占号分钟数', type: 'number', value: String(v.holdMinutes) },
              ]}
              submit={(f) =>
                save(
                  '/outpatient/actions/configure',
                  'POST',
                  {
                    expectedVersion: v.version,
                    checkInMinutes: Number(f.提前报到分钟数),
                    holdMinutes: Number(f.占号分钟数),
                  },
                  '参数已保存',
                )
              }
            />
          )}
        </>
      ) : (
        error
      )}
    </section>
  )
}
