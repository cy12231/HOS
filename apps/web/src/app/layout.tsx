import type { ReactNode } from 'react'
import './globals.css'

// 科室概览使用当天的班次和就诊日期。
export const dynamic = 'force-dynamic'

export const metadata = {
  title: '智慧医院',
  description: '医院管理、科室运营、门诊接诊与护理协作工作台',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  )
}
