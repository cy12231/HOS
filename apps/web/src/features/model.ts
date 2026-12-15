import { createContext, useContext } from 'react'

export const roles = ['超级管理员', '科室主任', '医生', '护士'] as const
export type Role = (typeof roles)[number]
export const menus: Record<Role, string[]> = {
  超级管理员: [
    '系统概览',
    '医院管理',
    '科室管理',
    '科室排班',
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
  version: number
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
  patientNo: string
  doctorName: string
  day: string
  care: string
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
export type Shift = {
  version: number
  name: string
  role: string
  id: string
  day: string
  staff: string
  period: string
  dept: string
}
export type Department = {
  version: number
  active: boolean
  id: string
  name: string
  location: string
}
export type Log = { actor: string; action: string; time: string; dept: string }

export const today = (offset = 0) =>
  new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10)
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

export const periods = ['早班', '中班', '晚班']
export type Result<T> = { items: T[]; page: number; pageSize: number; total: number }
export type Data = {
  demo: boolean
  user: User
  users: User[]
  departments: Department[]
  logs: Log[]
  patients: Patient[]
  entries: Entry[]
  hospital: { 医院名称: string; 医院地址: string; 联系电话: string }
  settings: { 每页条数: string; 会话超时: string; 系统公告: string }
  denied: Partial<Record<Role, string[]>>
  policyVersions: Record<Role, number>
  version: number
  csrf: string
  hospitalId: string
  hospitalVersion: number
  permissions: string[]
}
export type Workspace = {
  data: Data
  save: (path: string, method: string, body: unknown, message: string) => Promise<void>
  user: User
  page: string
  scheduleDept?: string
  scheduleStaff?: string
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
