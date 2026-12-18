import { useQuery } from './api'
export function Workload() {
  const { value, error } = useQuery<Record<string, number | null>>('/reports/workload')
  return (
    <section className="panel mb-5" aria-label="本科室本人工作量">
      <div className="flex flex-wrap gap-6">
        {value
          ? Object.entries(value).map(([label, n]) =>
              n === null ? null : (
                <div className="flex-1 min-w-28" key={label}>
                  <span className="text-sm text-slate-600">{label}</span>
                  <strong className="block text-2xl text-teal-800">{n}</strong>
                </div>
              ),
            )
          : error || '正在统计今日工作量…'}
      </div>
    </section>
  )
}
