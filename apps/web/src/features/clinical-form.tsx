import { useRef, useState } from 'react'
import type { Price } from './outpatient'
import { ApiError, useList, useQuery } from './api'
import { uid, useHospital, type Patient } from './model'
import { Editor, Empty, Modal, SearchBox, Table, type Field } from './ui'

export const titles = {
  orders: '开具医嘱',
  'exam-requests': '申请检查检验',
  prescriptions: '开具处方',
  'nursing-tasks': '新建护理任务',
  'vital-signs': '记录生命体征',
  'status-events': '记录患者状态',
  'nursing-records': '新增护理记录',
  incidents: '登记护理异常',
  handovers: '交班',
}
export type Resource = keyof typeof titles
export function localTime(value?: string) {
  return new Date((value ? Date.parse(value) : Date.now()) + 8 * 3600000).toISOString().slice(0, 16)
}
export const displayTime = (value: string) => localTime(value).replace('T', ' ')
export const instant = (value: string) => value.slice(0, 16) + ':00+08:00'
export const textField = (name: string, label: string, optional = false): Field => ({
  name,
  label,
  type: 'textarea',
  optional,
})
export const timeField = (name: string, label: string): Field => ({
  name,
  label,
  type: 'datetime-local',
  value: localTime(),
})

export function useClinicalWrite() {
  const { save } = useHospital()
  const retry = useRef<{ fingerprint: string; key: string } | null>(null)
  return async (path: string, method: string, body: unknown, message: string) => {
    const fingerprint = JSON.stringify([path, method, body])
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: uid() }
    try {
      await save(path, method, body, message, retry.current.key)
      retry.current = null
    } catch (e) {
      if (e instanceof ApiError) throw e
      throw new Error('提交结果暂未确认，请保持内容不变重试，或刷新列表核对')
    }
  }
}

function ChooseVisit({ choose, close }: { choose: (p: Patient) => void; close: () => void }) {
  const { user, allowed, data } = useHospital()
  const doctor = user.role === '医生'
  const [day, setDay] = useState(data.businessDay)
  const [keyword, search] = useState('')
  const { rows, remote, error, loading } = useList<Patient>('/patients', {
    view: 'queue',
    from: day,
    to: day,
    keyword,
    status: doctor ? '已接诊' : '',
  })
  return (
    <Modal title={doctor ? '选择已接诊患者' : '选择护理患者'} close={close}>
      <div className="filters">
        {(allowed('患者档案') || !doctor) && (
          <label>
            就诊日期{' '}
            <input
              type="date"
              value={day}
              onChange={(e) => setDay(e.target.value || data.businessDay)}
            />
          </label>
        )}
        <SearchBox value={keyword} onChange={search} placeholder="姓名、患者号或就诊号" />
      </div>
      {error || loading ? (
        <Empty text={error || '正在读取就诊信息…'} />
      ) : (
        <Table
          columns={['患者', '就诊号', '时间', '操作']}
          remote={remote}
          rows={rows.map((p) => ({
            id: p.id,
            cells: [
              p.name,
              p.id,
              p.time,
              doctor || p.care === '护理中' ? (
                <button key="choose" className="link" onClick={() => choose(p)}>
                  选择
                </button>
              ) : (
                p.care
              ),
            ],
          }))}
        />
      )}
    </Modal>
  )
}

export function NewEntry({
  resource,
  patient,
  close,
}: {
  resource: Resource
  patient?: Patient
  close: () => void
}) {
  const [target, choose] = useState(patient)
  const [count, setCount] = useState(1)
  const { staff, user } = useHospital()
  const save = useClinicalWrite()
  const catalog = useQuery<Price[]>(user.role === '医生' ? '/outpatient/catalog' : '')
  const priceOptions = (...kinds: string[]) =>
    catalog.value
      ?.filter((i) => kinds.includes(i.kind))
      .map((i) => ({
        value: i.code + ':' + i.version,
        label: i.kind + ' · ' + i.name + ' · ¥' + (i.price / 100).toFixed(2) + ' / ' + i.unit,
      })) ?? []
  if (!target) return <ChooseVisit choose={choose} close={close} />
  if (user.role === '医生' && !catalog.value)
    return (
      <Modal title="读取收费项目" close={close}>
        <Empty text={catalog.error || '正在加载…'} />
      </Modal>
    )
  const title = titles[resource]
  const recipients = staff
    .filter((u) => u.role === '护士' && u.active && u.id !== user.id)
    .map((u) => ({ label: u.name + ' · ' + u.id, value: u.id }))
  const indexes = Array.from({ length: count }, (_, i) => i + 1)
  const fields: Record<Resource, Field[]> = {
    orders: [
      textField('content', '医嘱内容'),
      {
        name: 'item',
        label: '关联护理项目',
        optional: true,
        options: [{ value: '', label: '不计费' }, ...priceOptions('护理费')],
      },
      textField('urgent', '紧急或必要护理依据（填写后可先执行，需留痕）', true),
    ],
    'exam-requests': [
      {
        name: 'item',
        label: '检查或检验项目',
        options: [
          {
            value: '',
            label: priceOptions('检查费', '检验费').length
              ? '请选择项目'
              : '暂无项目，请联系管理员配置价目',
          },
          ...priceOptions('检查费', '检验费'),
        ],
      },
      textField('purpose', '申请目的'),
    ],
    prescriptions: [
      ...indexes.flatMap((i): Field[] => [
        {
          name: 'medicine' + i,
          label: '药品 ' + i + ' 名称及规格',
          options: [
            {
              value: '',
              label: priceOptions('药品费').length
                ? '请选择药品'
                : '暂无药品，请联系管理员配置价目',
            },
            ...priceOptions('药品费'),
          ],
        },
        { name: 'quantity' + i, label: '数量', type: 'number' },
        textField('directions' + i, '用法'),
        textField('dose' + i, '单次用量（含单位）'),
        textField('frequency' + i, '用药频次'),
      ]),
      textField('note', '处方备注（选填）', true),
    ],
    'nursing-tasks': [textField('content', '任务内容'), timeField('plannedAt', '计划时间')],
    'vital-signs': [
      timeField('measuredAt', '测量时间'),
      ...[
        '体温（℃）',
        '脉搏（次/分）',
        '呼吸（次/分）',
        '收缩压（毫米汞柱）',
        '舒张压（毫米汞柱）',
        '血糖（毫摩尔/升）',
        '体重（千克）',
        '心率（次/分）',
      ].map((label, i): Field => ({
        name: [
          'temperature',
          'pulse',
          'respiration',
          'systolic',
          'diastolic',
          'glucose',
          'weight',
          'heartRate',
        ][i]!,
        label: label + (i > 1 ? '（选填）' : ''),
        optional: i > 1,
        type: 'number',
      })),
    ],
    'status-events': [textField('state', '患者状态')],
    'nursing-records': [
      textField('state', '患者状态'),
      textField('measures', '护理措施'),
      textField('outcome', '护理结果'),
    ],
    incidents: [
      timeField('occurredAt', '发生时间'),
      textField('description', '异常情况'),
      textField('response', '处理情况'),
    ],
    handovers: [
      {
        name: 'recipient',
        label: '接班护士',
        options: [
          { value: '', label: recipients.length ? '请选择接班护士' : '暂无同科室在岗护士' },
          ...recipients,
        ],
      },
      textField('state', '患者状态'),
      textField('pending', '未完成事项'),
    ],
  }
  const hint =
    resource === 'handovers'
      ? '。确认后护理分工和未完成任务将立即转给接班护士，你将无法继续查看本次就诊。'
      : ''
  return (
    <Editor
      title={title}
      fields={fields[resource]}
      close={close}
      button={'确认' + title}
      description={target.name + ' · 患者号 ' + target.patientNo + ' · 就诊号 ' + target.id + hint}
      secondaryAction={
        resource === 'prescriptions' ? (
          <div className="row">
            <button
              className="link"
              type="button"
              disabled={count >= 30}
              onClick={() => setCount(count + 1)}
            >
              添加药品
            </button>
            {count > 1 && (
              <button className="link" type="button" onClick={() => setCount(count - 1)}>
                移除末项
              </button>
            )}
          </div>
        ) : null
      }
      submit={async (f) => {
        let body: Record<string, unknown> = f
        if (resource === 'exam-requests')
          body = {
            ...f,
            category:
              catalog.value?.find((i) => i.code + ':' + i.version === f.item)?.kind === '检查费'
                ? '检查'
                : '检验',
          }
        if (resource === 'prescriptions')
          body = {
            note: f.note,
            items: indexes.map((i) => ({
              item: f['medicine' + i],
              quantity: Number(f['quantity' + i]),
              directions: f['directions' + i],
              dose: f['dose' + i],
              frequency: f['frequency' + i],
            })),
          }
        if (resource === 'nursing-tasks') body = { ...f, plannedAt: instant(f.plannedAt!) }
        if (resource === 'incidents') body = { ...f, occurredAt: instant(f.occurredAt!) }
        if (resource === 'vital-signs') {
          if (!!f.systolic !== !!f.diastolic) return '请同时填写收缩压和舒张压'
          body = { measuredAt: instant(f.measuredAt!) }
          for (const key of [
            'temperature',
            'pulse',
            'respiration',
            'systolic',
            'diastolic',
            'glucose',
            'weight',
            'heartRate',
          ])
            if (f[key]) body[key] = Number(f[key])
        }
        await save(
          '/encounters/' + target.id + '/' + resource,
          'POST',
          body,
          resource === 'handovers' ? '已交班，护理分工已转移' : title + '成功',
        )
      }}
    />
  )
}
