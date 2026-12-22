import { useState } from 'react'
import { useHospital } from './model'
import { useQuery } from './api'
import { useClinicalWrite } from './clinical-form'
import { Badge, Editor, Empty, Modal, Table, Title } from './ui'
import { Action, money, type Price } from './outpatient'
type Slot = {
  id: string
  shiftId: string
  itemId: string
  version: number
  room: string
  start: string
  end: string
  doctor: string
  intro: string
  status: string
  capacity: number
  remaining: number
  fee: number
  feeName: string
  bookings: { number: string; status: string; queueNo: number }[]
}
type List = {
  items: Slot[]
  shifts: { id: string; period: string; member: { user: { name: string } } }[]
}
export default function Slots({ department }: { department?: string }) {
  const { page, user, go, allowed, data } = useHospital()
  const [day, setDay] = useState(data.businessDay)
  const [editing, set] = useState<Slot | null>()
  const [details, show] = useState<Slot>()
  const save = useClinicalWrite()
  const canEdit = page === '门诊出诊',
    source = page === '号源管理'
  const { value, error } = useQuery<List>(
    '/outpatient/slots?day=' + day + '&dept=' + encodeURIComponent(department ?? user.dept),
  )
  const catalog = useQuery<Price[]>(canEdit ? '/outpatient/catalog' : '')
  const items = catalog.value?.filter((i) => i.kind === '挂号费') ?? []
  const [capacity, adjust] = useState<Slot>()
  return (
    <>
      {!department && (
        <Title
          action={
            canEdit ? (
              <button className="primary" onClick={() => set(null)}>
                新增出诊
              </button>
            ) : null
          }
        >
          {page}
        </Title>
      )}
      <section className="panel">
        {department && <h2>门诊出诊与号源监管</h2>}
        <div className="filters">
          <input
            type="date"
            aria-label="出诊日期"
            value={day}
            onChange={(e) => setDay(e.target.value || data.businessDay)}
          />
          <button className="secondary" onClick={() => setDay(data.businessDay)}>
            今天
          </button>
          {(canEdit || source) && allowed(canEdit ? '号源管理' : '门诊出诊') && (
            <button className="link" onClick={() => go(canEdit ? '号源管理' : '门诊出诊')}>
              {canEdit ? '前往号源管理' : '维护出诊'}
            </button>
          )}
        </div>
        {canEdit && (
          <p className="summary">
            {catalog.value &&
              !items.length &&
              '暂无可用挂号费，请联系超级管理员在「收费项目」中新增或启用挂号费。'}
            {value && !value.shifts.length && '当日暂无医生排班，请先到「科室排班」安排医生。'}
            {value &&
              value.shifts.length > 0 &&
              items.length > 0 &&
              '请在医生的当日班次内新增出诊。'}
            出诊草稿需在「号源管理」发布后，患者才能预约。
          </p>
        )}
        {source && value && !value.items.length && (
          <p className="summary">当日暂无出诊记录，请核对日期或前往「门诊出诊」新增出诊。</p>
        )}
        {value ? (
          <Table
            columns={['出诊医生', '时间', '诊室', '余号 / 总号', '挂号费', '状态', '操作']}
            rows={value.items.map((s) => {
              const body = { id: s.id, expectedVersion: s.version }
              return {
                id: s.id,
                cells: [
                  s.doctor,
                  s.start + '–' + s.end,
                  s.room,
                  (s.status === '已发布' ? s.remaining : '—') + ' / ' + s.capacity,
                  money(s.fee),
                  <Badge key="state" value={s.status} />,
                  <div key="actions" className="row">
                    <button className="link" onClick={() => show(s)}>
                      详情
                    </button>
                    {canEdit && s.status === '草稿' && (
                      <button className="link" onClick={() => set(s)}>
                        编辑
                      </button>
                    )}
                    {source && s.status !== '已停诊' && (
                      <>
                        <Action
                          name={s.status === '已发布' ? '暂停' : '发布'}
                          path="source"
                          body={{ ...body, action: s.status === '已发布' ? '暂停' : '发布' }}
                        />
                        <button className="link" onClick={() => adjust(s)}>
                          调量
                        </button>
                        <Action
                          name="停诊"
                          path="source"
                          body={{ ...body, action: '停诊' }}
                          description="停诊后未报到挂号将取消，并登记患者通知。已收费的挂号将转入待退款。"
                        />
                      </>
                    )}
                  </div>,
                ],
              }
            })}
          />
        ) : (
          <Empty text={error || '正在读取…'} />
        )}
      </section>
      {details && (
        <Modal title={details.doctor + ' · ' + details.room} close={() => show(undefined)}>
          <p className="summary">
            {details.feeName} {day} {details.start}–{details.end}
          </p>
          <p>{details.intro || '未填写医生简介'}</p>
          <Table
            columns={['挂号编号', '号码', '状态']}
            rows={details.bookings.map((b) => ({
              id: b.number,
              cells: [b.number, b.queueNo ?? '—', b.status],
            }))}
          />
        </Modal>
      )}
      {capacity && (
        <Editor
          title="调整号源"
          fields={[{ name: '总号源', type: 'number', value: String(capacity.capacity) }]}
          close={() => adjust(undefined)}
          submit={(f) =>
            save(
              '/outpatient/actions/source',
              'POST',
              {
                id: capacity.id,
                expectedVersion: capacity.version,
                action: '调整',
                capacity: Number(f.总号源),
              },
              '号源已更新',
            )
          }
        />
      )}
      {editing !== undefined &&
        (value?.shifts.length && items.length ? (
          <Editor
            title={day + ' · 门诊出诊'}
            close={() => set(undefined)}
            description="早班 00时至08时，中班 08时至16时，晚班 16时至24时。沿用系统排班时段。"
            fields={[
              {
                name: '班次',
                value: editing?.shiftId,
                options: value.shifts.map((s) => ({
                  value: s.id,
                  label: s.member.user.name + ' · ' + s.period,
                })),
              },
              { name: '开始时间', type: 'time', value: editing?.start },
              { name: '结束时间', type: 'time', value: editing?.end },
              { name: '诊室', value: editing?.room },
              { name: '总号源', type: 'number', value: String(editing?.capacity ?? 30) },
              {
                name: '挂号项目',
                value: editing?.itemId,
                options: items.map((i) => ({
                  value: i.id,
                  label: i.name + ' · ' + money(i.price),
                })),
              },
            ]}
            submit={(f) =>
              save(
                '/outpatient/actions/slot',
                'POST',
                {
                  id: editing?.id,
                  expectedVersion: editing?.version,
                  shiftId: f.班次,
                  start: f.开始时间,
                  end: f.结束时间,
                  room: f.诊室,
                  capacity: Number(f.总号源),
                  itemId: f.挂号项目,
                },
                '出诊草稿已保存',
              )
            }
          />
        ) : (
          <Modal title="新增出诊" close={() => set(undefined)}>
            <Empty
              text={
                error ||
                catalog.error ||
                (!value?.shifts.length
                  ? '当日暂无医生排班，请先到科室排班安排医生。'
                  : '请先由管理员在收费项目中启用挂号费。')
              }
            />
          </Modal>
        ))}
    </>
  )
}
