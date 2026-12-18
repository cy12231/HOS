import { Workload } from './workload'
import { useState } from 'react'
import { useHospital } from './model'
import { Title } from './ui'
import { Patients } from './department'
import { ClinicalList } from './clinical-list'
import type { Resource } from './clinical-form'

import { Exams, Triage } from './triage'
const pages: Record<string, Resource> = {
  医嘱执行: 'orders',
  护理任务: 'nursing-tasks',
  生命体征: 'vital-signs',
  交接班: 'handovers',
}
const records: Record<string, Resource> = {
  护理记录: 'nursing-records',
  患者状态: 'status-events',
  护理异常: 'incidents',
}
export default function Nursing() {
  const { page, allowed, data } = useHospital()
  const [tab, change] = useState('护理记录')
  if (page === '护理患者') return <Patients />
  if (page === '患者报到' || page === '候诊管理') return <Triage />
  if (page === '医嘱执行')
    return (
      <>
        <ClinicalList resource="orders" />
        {data.examAllowed && <Exams />}
      </>
    )
  if (page === '护理工作台')
    return (
      <>
        <Workload />
        {allowed('候诊管理') && <Triage embedded />}
        <Patients />
        {allowed('护理任务') && (
          <>
            <h2 className="chart-header">我的护理任务</h2>
            <ClinicalList resource="nursing-tasks" embedded />
          </>
        )}
      </>
    )
  if (page === '护理记录')
    return (
      <>
        <Title>{page}</Title>
        <div className="tabs">
          {Object.keys(records).map((k) => (
            <button key={k} className={k === tab ? 'active' : ''} onClick={() => change(k)}>
              {k}
            </button>
          ))}
        </div>
        <ClinicalList key={tab} resource={records[tab]!} embedded />
      </>
    )
  return <ClinicalList resource={pages[page]!} />
}
