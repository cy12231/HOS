'use client'

import { useState } from 'react'
import {
  BookOpen,
  Download,
  MessageCircle,
  RefreshCw,
  Search,
  ThumbsUp,
  Activity,
  Gauge,
  Coins,
} from 'lucide-react'
import { useLoad, type Identity, type KnowledgeStats } from './client'
import { titles } from './art'

const percent = (v: number | null) => (v === null ? '暂无数据' : v + '%')
const price = (v: string | null) =>
  v === null
    ? '待核价'
    : '¥' +
      (Number(v) / 1000000).toLocaleString('zh-CN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      })
const trends = { queries: '问答', reads: '阅读', downloads: '下载' }

export function StatsView({ who, department }: { who: Identity; department: boolean }) {
  const [days, period] = useState(30)
  const [revision, refresh] = useState(0)
  const { data, error } = useLoad<KnowledgeStats>(who, '/statistics?days=' + days, revision)
  const reload = () => refresh((n) => n + 1)
  return (
    <div className="kb-stats">
      <div className="kb-line kb-heading">
        <h2>知识库运营统计</h2>
        <div className="kb-buttons">
          {[7, 30, 90].map((n) => (
            <button key={n} aria-pressed={days === n} onClick={() => period(n)}>
              近{n}天
            </button>
          ))}
          <button onClick={reload} aria-label="刷新统计">
            <RefreshCw size={16} />
            刷新
          </button>
        </div>
      </div>
      <p className="kb-stats-caption">
        {department ? '本科室' : '全院'}授权范围 ·
        按上海时间汇总，含今天。访问和问答从统计功能启用时开始记录。
      </p>
      {error ? (
        <div className="kb-empty" role="alert">
          {error}
          <button onClick={reload}>重新加载</button>
        </div>
      ) : data ? (
        <Report data={data} />
      ) : (
        <div role="status" className="kb-empty">
          正在加载统计数据…
        </div>
      )}
    </div>
  )
}

function Report({ data }: { data: KnowledgeStats }) {
  const [trend, select] = useState<keyof typeof trends>('queries')
  const s = data.summary
  const cards = [
    ['问答请求', s.queryCount, MessageCircle, '重复提交已去重'],
    ['文档阅读', s.readCount, BookOpen, '每次成功预览计一次'],
    ['文档下载', s.downloadCount, Download, '成功下载次数'],
    ['检索命中率', percent(s.hitRate), Search, '命中 ' + s.hitCount + ' · 未命中 ' + s.missCount],
    [
      '回答满意率',
      percent(s.satisfactionRate),
      ThumbsUp,
      '有帮助 ' + s.helpful + ' · 无帮助 ' + s.notHelpful,
    ],
    [
      '请求失败率',
      percent(s.failureRate),
      Activity,
      '超时 ' + s.timeoutCount + ' · 系统失败 ' + s.failedCount,
    ],
    ['模型调用', s.callCount, Gauge, '包含重试和本地模拟'],
    [
      '估算费用',
      s.callCount ? price(s.costMicros) : '暂无数据',
      Coins,
      '待核价 ' + s.pendingPrice + ' 次',
    ],
  ] as const
  const max = Math.max(0, ...data.daily.map((d) => d[trend]))
  return (
    <>
      <div className="kb-stats-cards">
        {cards.map(([label, value, Icon, detail]) => (
          <div key={label} className="kb-stats-card">
            <Icon size={19} />
            <span>{label}</span>
            <strong>{value.toLocaleString('zh-CN')}</strong>
            <small>{detail}</small>
          </div>
        ))}
      </div>
      <div className="kb-stats-grid">
        <section className="kb-stats-panel">
          <div className="kb-line">
            <h3>使用趋势</h3>
            <div className="kb-buttons">
              {(['queries', 'reads', 'downloads'] as const).map((key) => (
                <button key={key} aria-pressed={key === trend} onClick={() => select(key)}>
                  {trends[key]}
                </button>
              ))}
            </div>
          </div>
          {max ? (
            <div className="kb-bars" aria-label={trends[trend] + '趋势图'}>
              {data.daily.map((d) => (
                <div className="kb-bar-item" key={d.date} title={d.date + ' · ' + d[trend] + ' 次'}>
                  <div className="kb-stats-bar" style={{ height: (100 * d[trend]) / max + '%' }}>
                    <small>{d[trend]}</small>
                  </div>
                  <small>{d.date.slice(5)}</small>
                </div>
              ))}
            </div>
          ) : (
            <p className="kb-empty">
              近{data.range.days}天暂无{trends[trend]}记录
            </p>
          )}
          <p>
            独立检索 {s.searchCount} 次 · 业务查询 {s.lookupCount} 次 · 证据冲突 {s.conflictCount}{' '}
            次 · 主动停止 {s.stoppedCount} 次
          </p>
          <small>
            命中率按问答、检索和业务查询中已完成检索的请求计算。失败率包含超时，排除主动停止。满意率只计本期回答的最新有效评价。
          </small>
        </section>
        <section className="kb-stats-panel">
          <h3>热门主题与未命中</h3>
          {data.topics.map((t) => (
            <div className="kb-stats-detail" key={t.type}>
              <b>{titles[t.type]}</b>
              <span>
                {t.count} 次 · 未命中 {t.misses ?? '已隐藏'}
              </span>
            </div>
          ))}
          {!data.topics.length && <p className="kb-empty">暂无可展示的主题</p>}
          <small>按知识库类型归类，少于 {data.minimum} 次的主题和非零未命中明细已隐藏。</small>
        </section>
      </div>
      <section className="kb-stats-panel">
        <h3>模型调用与费用</h3>
        {data.models.map((m) => (
          <div
            className="kb-stats-detail"
            key={JSON.stringify([m.model, m.priceRevision, m.purpose])}
          >
            <b>
              {m.model === 'hos-local-chat'
                ? '本地模拟问答'
                : m.model === 'hos-hash'
                  ? '本地模拟向量'
                  : m.model}{' '}
              · {m.calls} 次
            </b>
            <span>平均 {Math.round(m.durationMs / m.calls)} 毫秒</span>
            <span>
              {m.unknownTokens === m.calls
                ? '未提供用量'
                : '输入 ' +
                  m.inputTokens +
                  ' 词元 · 输出 ' +
                  m.outputTokens +
                  ' 词元' +
                  (m.unknownTokens ? '（部分缺失）' : '')}
            </span>
            <span>
              {m.priceRevision === 'local-free-v1'
                ? '本地免费'
                : m.priceRevision
                  ? '价格版本 ' + m.priceRevision
                  : '价格未知'}{' '}
              · {price(m.costMicros)}
            </span>
          </div>
        ))}
        {!data.models.length && <p>本期暂无模型调用</p>}
      </section>
      <section className="kb-stats-panel">
        <h3>知识库使用排行</h3>
        <p>
          当前已启用 {s.activeBaseCount} / {s.baseCount} 个库 · 有效发布 {s.publishedDocumentCount}{' '}
          / {s.documentCount} 份文档 · 共 {s.chunkCount} 个分块 · 失败索引任务{' '}
          {data.tasks.FAILED ?? 0} 个
        </p>
        <small>{data.byType.map((item) => titles[item.type] + ' ' + item.count).join(' · ')}</small>
        <div className="kb-stats-table">
          <table>
            <thead>
              <tr>
                <th>知识库</th>
                <th>文档</th>
                <th>阅读</th>
                <th>问答</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {data.topBases.map((b) => (
                <tr key={b.id}>
                  <td>
                    {b.name}
                    <small>{titles[b.type]}</small>
                  </td>
                  <td>{b.documentCount}</td>
                  <td>{b.readCount}</td>
                  <td>{b.queryCount}</td>
                  <td className={b.active ? 'kb-state-on' : 'kb-state-off'}>
                    {b.active ? '启用' : '停用'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.topBases.length ? (
          <small>按问答量展示前 20 个库。跨库问答在每个所选库各计一次，总览仅计一次。</small>
        ) : (
          <p className="kb-empty">暂无可统计的知识库</p>
        )}
      </section>
    </>
  )
}
