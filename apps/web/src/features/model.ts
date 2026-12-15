import { createContext, useContext } from 'react'

export const roles = ['超级管理员', '科室主任', '医生', '护士'] as const
export type Role = (typeof roles)[number]
export const menus: Record<Role, string[]> = {
  超级管理员: [
    '系统概览',
    '医院管理',
    '科室管理',
    '用户管理',
    '角色权限',
    '系统参数',
    '操作日志',
    '运行监控',
  ],
  科室主任: ['科室概览', '科室人员', '科室排班', '科室患者', '业务监管', '运营统计'],
  医生: ['接诊工作台', '患者档案', '电子病历', '医嘱管理', '检查检验', '处方管理'],
  护士: ['护理工作台', '医嘱执行', '护理任务', '生命体征', '护理记录', '交接班'],
}

export type User = {
  id: string
  name: string
  role: Role
  dept: string
  otherDepts?: string[]
  photo: number
  active: boolean
  phone: string
}
export type Patient = {
  id: string
  name: string
  sex: string
  age: number
  dept: string
  time: string
  doctor: string
  seen: boolean
  record: Record<string, string>
  draft?: Record<string, string>
}
export type Entry = {
  id: string
  patient: string
  kind: string
  content: string
  author: string
  time: string
  status: string
  result?: string
  executor?: string
}
export type Shift = { id: string; day: string; staff: string; period: string; dept: string }
export type Department = { id: string; name: string; location: string }
export type Log = { actor: string; action: string; time: string; dept: string }

export const today = () => {
  const date = new Date()
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
export function clock() {
  return new Date().toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  })
}
export function uid() {
  return crypto.getRandomValues(new Uint32Array(3)).join('-')
}

const staff: [string, string, Role, string, number][] = [
  ['10001', '周明远', '超级管理员', 'all', 0],
  ['10023', '刘建华', '科室主任', 'heart', 1],
  ['10021', '林晓雨', '医生', 'heart', 2],
  ['10022', '陈思敏', '护士', 'heart', 3],
  ['10024', '王晨', '医生', 'lung', 4],
  ['10025', '赵静', '护士', 'nerve', 5],
  ['10026', '沈悦', '护士', 'heart', 6],
  ['10027', '徐文博', '医生', 'heart', 7],
  ['10028', '陈宇', '医生', 'heart', 8],
  ['10029', '许曼', '护士', 'heart', 5],
  ['10030', '周岚', '护士', 'heart', 6],
  ['10031', '李佳', '护士', 'heart', 3],
  ['10032', '秦川', '科室主任', 'lung', 7],
  ['10033', '许清', '护士', 'lung', 6],
]

const queue: [string, string, number, string][] = [
  ['张明', '男', 56, '间断心悸两天'],
  ['李芳', '女', 48, '复诊'],
  ['孙文海', '男', 61, '常规随访'],
  ['周敏', '女', 53, '复诊'],
  ['吴强', '男', 47, '复诊'],
  ['高阳', '男', 65, '常规随访'],
  ['许宁', '女', 42, '复诊'],
  ['郑凯', '男', 38, '初诊'],
  ['林静', '女', 62, '复诊'],
  ['郭浩', '男', 60, '常规随访'],
  ['乔安', '女', 35, '复诊'],
  ['姚立', '男', 48, '初诊'],
]
const patients: Patient[] = queue.map(([name, sex, age, chief], i) => ({
  id: String(260001 + i),
  name,
  sex,
  age,
  dept: i === 11 ? 'lung' : 'heart',
  time:
    String(9 + Math.floor((i + 2) / 4)).padStart(2, '0') + ':' + ['30', '45', '00', '15'][i % 4],
  doctor: i >= 8 && i < 11 ? '10027' : '10021',
  seen: i >= 5 && i !== 11,
  record: {
    主诉: chief,
    现病史: i === 0 ? '患者自述两天前开始出现心悸。' : '',
    既往史: '',
    过敏史: '',
    诊断: '',
  },
}))

const entries: Entry[] = [
  '生命体征记录',
  '护理评估',
  '患者状态记录',
  '护理记录',
  '交接核对',
  '护理随访',
  '护理评估',
  '护理记录',
  '交接核对',
].map((content, i) => ({
  id: 'task' + i,
  patient: patients[i]!.id,
  kind: '护理任务',
  content,
  author: '10022',
  time: ['09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '13:00', '13:30', '14:00'][i]!,
  status: i === 2 ? '进行中' : i > 5 ? '已完成' : '待执行',
}))
entries.push(
  {
    id: 'order1',
    patient: '260001',
    kind: '医嘱',
    content: '记录生命体征',
    author: '10021',
    time: '09:10',
    status: '待执行',
  },
  {
    id: 'order2',
    patient: '260002',
    kind: '医嘱',
    content: '登记患者状态',
    author: '10021',
    time: '09:20',
    status: '待执行',
  },
  {
    id: 'vital',
    patient: '260001',
    kind: '生命体征',
    content: '体温 36.6 ℃，脉搏 76 次/分',
    author: '10022',
    time: '09:15',
    status: '已记录',
  },
  {
    id: 'note',
    patient: '260001',
    kind: '护理记录',
    content: '患者已到诊，已核对身份信息。',
    author: '10022',
    time: '09:15',
    status: '已记录',
  },
  {
    id: 'shift',
    patient: '260001',
    kind: '交接班',
    content: '待完成生命体征记录，接班人：沈悦',
    author: '10022',
    time: '08:30',
    status: '已交接',
  },
)
export const periods = ['早班', '中班', '晚班']
export function initialData() {
  const users: User[] = staff.map(([id, name, role, dept, photo]) => ({
    id,
    name,
    role,
    dept,
    photo,
    otherDepts: id === '10021' ? ['lung'] : [],
    active: id !== '10025',
    phone: '',
  }))
  const shifts: Shift[] = users
    .filter((u) => u.dept === 'heart' && u.role !== '科室主任')
    .map((u, i) => ({
      id: u.id,
      staff: u.id,
      day: today(),
      period: periods[Math.floor((i * 3) / 8)]!,
      dept: u.dept,
    }))
  const departments: Department[] = [
    { id: 'heart', name: '心内科', location: '门诊楼 3 层' },
    { id: 'lung', name: '呼吸内科', location: '门诊楼 2 层' },
    { id: 'nerve', name: '神经内科', location: '门诊楼 4 层' },
  ]
  const logs: Log[] = [
    { actor: '10021', action: '开具医嘱', time: '09:10', dept: 'heart' },
    { actor: '10023', action: '更新科室排班', time: '08:45', dept: 'heart' },
    { actor: '10001', action: '登录系统', time: '08:00', dept: 'all' },
  ]
  return {
    users,
    departments,
    patients,
    entries,
    shifts,
    logs,
    hospital: { 医院名称: '仁和医院', 医院地址: '滨江路 128 号', 联系电话: '010-88886666' },
    settings: { 每页条数: '6', 会话超时: '30', 系统公告: '请及时核对科室排班与待办事项。' },
    denied: {} as Partial<Record<Role, string[]>>,
  }
}
export type Data = ReturnType<typeof initialData>
export type Workspace = {
  data: Data
  user: User
  page: string
  patients: Patient[]
  entries: Entry[]
  staff: User[]
  deptName: (id: string) => string
  person: (id: string) => string
  commit: (patch: Partial<Data>, message: string) => void
  notify: (message: string) => void
  go: (page: string) => void
  allowed: (page: string) => boolean
}
export const Context = createContext<Workspace | null>(null)
export function useHospital() {
  const value = useContext(Context)
  if (!value) throw new Error('未加载工作区')
  return value
}
