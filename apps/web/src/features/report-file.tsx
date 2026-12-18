import { useState } from 'react'
import { useHospital } from './model'
import { request } from './api'
export type FileData = { mediaType: string; content: string }
export function saveAttachment(file: FileData) {
  const ext =
    file.mediaType === 'application/pdf' ? 'pdf' : file.mediaType === 'image/png' ? 'png' : 'jpg'
  const buf = Uint8Array.from(atob(file.content), (x) => x.charCodeAt(0))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([buf], { type: file.mediaType }))
  a.download = '检查检验报告.' + ext
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
export function ReportFile({
  id,
  version,
  hasFile,
}: {
  id: string
  version: number
  hasFile?: boolean
}) {
  const { data } = useHospital()
  const [exists, ready] = useState(hasFile)
  const [busy, lock] = useState(false)
  const [message, set] = useState('')
  const path = '/outpatient/reports/' + id + '/' + version + '/attachment'
  async function handle(file?: File) {
    if (busy) return
    lock(true)
    set('')
    try {
      if (!file) {
        saveAttachment(await request<FileData>(path, data))
        return
      }
      if (!file.size || file.size > 5242880) throw new Error('请选择不超过 5 兆字节的非空文件')
      const form = new FormData()
      form.append('file', file)
      const res = await fetch('/api/v1' + path, {
        method: 'POST',
        body: form,
        headers: { 'X-Context-Version': String(data.version), 'X-CSRF-Token': data.csrf },
      })
      const payload = await res.json()
      if (!res.ok || !payload.data) throw new Error(payload.message || '上传失败')
      ready(true)
      set('附件已关联到本次发布')
    } catch (e) {
      set(e instanceof TypeError ? '附件服务连接失败，请刷新后重试' : (e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <section className="summary">
      {exists ? (
        <button className="link" disabled={busy} onClick={() => void handle()}>
          下载本版报告附件
        </button>
      ) : (
        <label>
          添加报告附件（单份，最多 5 兆字节，支持 PDF、PNG、JPEG）
          <input
            type="file"
            accept="application/pdf,image/png,image/jpeg"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file && confirm('确认上传至当前报告？患者将可下载，更正时需先撤回报告。'))
                void handle(file)
            }}
          />
        </label>
      )}
      <span role="status">{busy ? '正在处理…' : message}</span>
    </section>
  )
}
