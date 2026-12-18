'use client'

import { useHospital } from './model'
import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Boxes,
  CircleHelp,
  Cloud,
  Database,
  HardDrive,
  RefreshCw,
  X,
} from 'lucide-react'
import type { ApiSuccess, HealthReport, ServiceKey } from '@hos/contracts'

const services = [
  { key: 'api', title: '应用接口', description: '处理前端请求与业务数据', icon: Boxes },
  {
    key: 'database',
    title: '关系数据库',
    description: '检查数据库、角色权限、医院和管理员账号',
    icon: Database,
  },
  { key: 'cache', title: '缓存服务', description: '验证缓存认证与连接响应', icon: HardDrive },
  { key: 'storage', title: '对象存储', description: '检查文件服务是否就绪', icon: Cloud },
] as const

export default function Home() {
  const { data: session } = useHospital()
  type Details = HealthReport & {
    metrics: {
      count: number
      p95: number
      errors: number
      denied: number
      auditFailures: number
      pending: number
      pool?: number
    }
    changes: { key: string; ready: boolean; time: string }[]
  }
  const [report, setReport] = useState<Details | null>(null)
  const [checking, setChecking] = useState(true)
  const [sequence, setSequence] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    let active = true
    async function loadStatus() {
      try {
        const response = await fetch('/api/v1/health/details', {
          headers: { 'X-Context-Version': String(session.version) },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error()
        const { data }: ApiSuccess<Details> = await response.json()
        if (active) setReport(data)
      } catch {
        if (active) setReport(null)
      } finally {
        clearTimeout(timeout)
        if (active) setChecking(false)
      }
    }
    void loadStatus()
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [sequence, session.version])

  function status(key: ServiceKey) {
    if (checking) return '检查中'
    if (!report) return key === 'api' ? '连接失败' : '未检测'
    return report.services[key] ? '正常' : '未就绪'
  }

  const ready = services.filter((item) => report?.services[item.key]).length
  return (
    <>
      <header className="border-b border-slate-200 bg-white">
        <div className="wrap flex h-18 items-center justify-between">
          <div className="flex items-center gap-3 text-xl font-bold tracking-tight">
            <span className="brand">
              <Activity strokeWidth={2.6} size={26} />
            </span>
            智慧医院
          </div>
          <a
            className="flex items-center gap-2 text-sm font-medium text-teal-800 hover:underline"
            href="/api/docs"
            target="_blank"
            rel="noreferrer"
          >
            <BookOpen size={17} />
            接口文档
            <ArrowUpRight size={16} />
          </a>
        </div>
      </header>
      <div className="wrap py-10 sm:py-16">
        <div className="mb-7 flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="mb-2 text-sm font-semibold tracking-wider text-teal-700">本地开发环境</p>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">系统运行概览</h1>
          </div>
          <button
            className="refresh"
            disabled={checking}
            onClick={() => {
              setChecking(true)
              setSequence((n) => n + 1)
            }}
          >
            <RefreshCw size={16} className={checking ? 'animate-spin' : ''} />
            重新检查
          </button>
        </div>
        <section
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
          aria-label="基础服务"
          aria-live="polite"
        >
          <div className="flex items-center justify-between gap-4 bg-teal-50/80 px-5 py-6 sm:px-8">
            <div>
              <h2 className="text-lg font-semibold">
                {checking
                  ? '正在检查服务'
                  : !report
                    ? '应用接口连接失败'
                    : ready === services.length
                      ? '所有服务正常'
                      : '部分服务未就绪'}
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                {report
                  ? '上次检查时间 ' + new Date(report.checkedAt).toLocaleTimeString('zh-CN')
                  : checking
                    ? '正在获取运行状态'
                    : '请确认后端服务已启动'}
              </p>
            </div>
            <div className="text-right">
              <span className="text-3xl font-bold text-teal-800">{checking ? '–' : ready}</span>
              <span className="ml-1 text-slate-600">/ 4</span>
              <div className="text-xs text-slate-600">已就绪</div>
            </div>
          </div>
          <ul className="divide-y divide-slate-100 px-5 sm:px-8">
            {services.map(({ key, title, description, icon: Icon }) => (
              <li key={key} className="flex items-center gap-3 py-5 sm:gap-5">
                <div className="rounded-xl bg-slate-100 p-3 text-slate-600">
                  <Icon size={22} />
                </div>
                <div className="flex-1">
                  <h3 className="font-semibold">
                    {title}
                    {key === 'database' && report
                      ? report.databaseMode === 'sqlite'
                        ? ' · SQLite 演示库'
                        : ' · PostgreSQL'
                      : ''}
                  </h3>
                  <p className="mt-1 text-sm text-slate-500">{description}</p>
                </div>
                <span className="status" data-state={status(key)}>
                  {status(key)}
                </span>
              </li>
            ))}
          </ul>
        </section>
        {report && (
          <section className="panel mt-5">
            <h2>接口与业务监控</h2>
            <p className="check-row">
              本实例最近 {report.metrics.count} 次请求 · 95% 请求耗时不超过 {report.metrics.p95}{' '}
              毫秒
            </p>
            <p className="check-row">
              服务错误率{' '}
              {report.metrics.count
                ? ((report.metrics.errors * 100) / report.metrics.count).toFixed(1)
                : 0}
              % · 身份或权限拒绝 {report.metrics.denied} 次 · 本实例累计审计写入失败{' '}
              {report.metrics.auditFailures} 次
            </p>
            <p className="check-row">
              应用账号数据库连接数 {report.metrics.pool ?? '不适用'} · 待退款或待核对订单{' '}
              {report.metrics.pending} 笔
            </p>
            {report.changes.map((x, i) => (
              <p key={i} className="check-row">
                {new Date(x.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} ·{' '}
                {services.find((s) => s.key === x.key)?.title} · {x.ready ? '已恢复' : '服务异常'}
              </p>
            ))}
          </section>
        )}
        <Dialog.Root>
          <Dialog.Trigger className="mt-5 inline-flex items-center gap-2 text-sm text-slate-600 hover:text-teal-800">
            <CircleHelp size={16} />
            服务未就绪时如何处理？
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 bg-slate-900/40" />
            <Dialog.Content className="fixed top-1/2 left-1/2 w-[min(90vw,430px)] -translate-1/2 rounded-2xl bg-white p-7 shadow-xl">
              <Dialog.Title className="text-xl font-bold">连接检查</Dialog.Title>
              <Dialog.Description className="mt-4 leading-7 text-slate-600">
                {report?.databaseMode === 'sqlite'
                  ? '当前使用独立演示库，缓存和对象存储未启动时会显示未就绪。如需连接 PostgreSQL，请启动 Docker Desktop 后使用 npm run dev。'
                  : '请在项目根目录运行 npm run doctor 检查容器和数据库连接。恢复后点击“重新检查”。'}
              </Dialog.Description>
              <Dialog.Close
                aria-label="关闭"
                className="absolute top-6 right-6 rounded p-1 hover:bg-slate-100"
              >
                <X size={20} />
              </Dialog.Close>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </>
  )
}
