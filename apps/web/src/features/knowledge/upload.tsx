import { useRef, useState, type FormEvent } from 'react'
import { FileUp } from 'lucide-react'
import { tree, type Detail, type Identity } from './client'

type Entry = {
  file: File
  title: string
  key: string
  error?: string
  progress?: number
  revision?: number
}
type Props = {
  who: Identity
  base: Detail
  target?: { id: string; title: string; version: number }
  busy: boolean
  setBusy: (busy: boolean) => void
  done: () => void
}
export function validateFile(file: Pick<File, 'size' | 'name'>) {
  if (!/\.(md|txt|pdf|docx)$/i.test(file.name)) return '不支持该文件格式'
  if (!file.size) return '文件为空'
  if (file.size > 20 * 1024 * 1024) return '文件超过 20 兆字节'
}
function send(
  who: Identity,
  path: string,
  body: FormData,
  key: string,
  progress: (n: number) => void,
) {
  return new Promise<number>((resolve, reject) => {
    const req = new XMLHttpRequest()
    req.open('POST', '/api/v1/knowledge/' + path)
    req.timeout = 90000
    req.setRequestHeader('Idempotency-Key', key)
    req.setRequestHeader('X-CSRF-Token', who.csrf)
    req.setRequestHeader('X-Context-Version', String(who.version))
    req.upload.onprogress = (e) => {
      if (e.lengthComputable) progress(Math.floor((100 * e.loaded) / e.total))
    }
    req.responseType = 'json'
    req.onerror = req.ontimeout = req.onabort = () => reject(new Error('未收到上传结果，请重试'))
    req.onload = () => {
      if (req.status >= 200 && req.status < 300 && req.response?.data?.revision)
        resolve(req.response.data.revision)
      else
        reject(
          new Error(
            req.response?.message ||
              (req.status === 413 ? '文件过大' : '上传失败，请检查网络或重新登录'),
          ),
        )
    }
    req.send(body)
  })
}

export function UploadForm({ who, base, target, busy, setBusy, done }: Props) {
  const [entries, set] = useState<Entry[]>([])
  const [error, warn] = useState('')
  const [started, start] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const metadata = useRef<FormData | null>(null)
  const max = target ? 1 : 10
  const count = entries.filter((x) => x.revision).length
  function select(files: File[]) {
    warn('')
    if (files.length > max) {
      set([])
      warn('每次最多选择 ' + max + ' 个文件')
      if (input.current) input.current.value = ''
      return
    }
    set(
      files.map((file) => ({
        file,
        title: file.name.replace(/\.[^.]+$/, '').slice(0, 120),
        key: crypto.randomUUID(),
        error: validateFile(file),
      })),
    )
  }
  function change(key: string, patch: Partial<Entry>) {
    set((old) => old.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = (metadata.current ??= new FormData(e.currentTarget))
    const path = target ? 'documents/' + target.id + '/versions' : 'bases/' + base.id + '/documents'
    setBusy(true)
    start(true)
    try {
      for (const row of entries) {
        if (row.revision || validateFile(row.file)) continue
        const body = new FormData()
        for (const [k, v] of form)
          if (typeof v === 'string' && v && k !== 'tagIds')
            body.set(
              k,
              ['effectiveAt', 'expiresAt', 'reviewDueAt'].includes(k)
                ? new Date(v).toISOString()
                : v,
            )
        if (target) body.set('expectedVersion', String(target.version))
        else {
          body.set('title', row.title.trim())
          body.set('tagIds', form.getAll('tagIds').join(','))
        }
        body.set('file', row.file)
        change(row.key, { progress: 0, error: undefined })
        try {
          const revision = await send(who, path, body, row.key, (progress) =>
            change(row.key, { progress }),
          )
          change(row.key, { revision, progress: 100 })
        } catch (e) {
          change(row.key, { error: e instanceof Error ? e.message : '上传失败' })
        }
      }
    } finally {
      setBusy(false)
    }
  }
  const pending = entries.some((row) => !row.revision && !validateFile(row.file))
  return (
    <form onSubmit={submit}>
      <p>
        {base.name}
        {target ? ' · ' + target.title : ' · 每批最多 10 个文件'}。支持
        PDF、DOCX、TXT、Markdown，单个文件不超过 20 兆字节。请先移除可识别患者的信息。
      </p>
      <label className="kd-drop">
        <FileUp />
        选择{target ? '新版本文件' : '一个或多个文件'}
        <input
          type="file"
          ref={input}
          disabled={started}
          accept=".pdf,.docx,.md,.txt"
          multiple={!target}
          onChange={(e) => select(Array.from(e.target.files ?? []))}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {entries.map((row) => (
        <div className="kd-entry" key={row.key}>
          <b>{row.file.name}</b> · {Math.ceil(row.file.size / 1024)} 千字节
          {!target && !validateFile(row.file) && (
            <label>
              文档标题
              <input
                disabled={started}
                maxLength={120}
                required
                pattern=".*\S.*"
                value={row.title}
                onChange={(e) => change(row.key, { title: e.target.value })}
              />
            </label>
          )}
          {row.progress !== undefined && (
            <progress max={100} value={row.progress} aria-label={row.file.name} />
          )}
          <div role="status">
            {row.error ? (
              <span role="alert">{row.error}</span>
            ) : row.revision ? (
              '上传成功 · 第 ' + row.revision + ' 版 · 待处理'
            ) : row.progress === 100 ? (
              '正在校验内容…'
            ) : row.progress !== undefined ? (
              row.progress + '%'
            ) : (
              '等待上传'
            )}
          </div>
        </div>
      ))}
      <fieldset disabled={started} className="kd-meta">
        {!target && (
          <>
            <label>
              所属分类
              <select name="categoryId" required defaultValue="">
                <option value="">请选择分类</option>
                {tree(base.categories).map((c) => (
                  <option key={c.id} value={c.id}>
                    {'　'.repeat(c.level)}
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {!!base.tags.length && (
              <div className="kb-buttons">
                标签
                {base.tags.map((t) => (
                  <label className="kd-tag" key={t.id}>
                    <input type="checkbox" name="tagIds" value={t.id} />
                    {t.name}
                  </label>
                ))}
              </div>
            )}
          </>
        )}
        <details>
          <summary>来源、摘要与时效信息（选填）</summary>
          <label>
            资料来源
            <input name="source" maxLength={300} />
          </label>
          <label>
            摘要
            <textarea name="summary" maxLength={1000} />
          </label>
          <div className="kb-fields">
            <label>
              发布机构
              <input name="publisher" maxLength={120} />
            </label>
            <label>
              来源版本
              <input name="sourceVersion" maxLength={80} />
            </label>
            <label>
              发布日期
              <input type="date" name="sourceDate" />
            </label>
            <label>
              复核期限
              <input type="datetime-local" name="reviewDueAt" />
            </label>
            <label>
              生效时间
              <input type="datetime-local" name="effectiveAt" />
            </label>
            <label>
              失效时间
              <input type="datetime-local" name="expiresAt" />
            </label>
          </div>
        </details>
      </fieldset>
      {started && (
        <p role="status">
          已上传 {count} / {entries.length} 份。成功的文档保存为草稿，可在「我的投稿」中查看。
        </p>
      )}
      <div className="kb-buttons">
        {started && (
          <button type="button" disabled={busy} onClick={done}>
            完成
          </button>
        )}
        {(!started || pending) && (
          <button disabled={busy || !pending} className="kb-primary">
            {busy ? '正在上传…' : started ? '重试失败项' : '开始上传'}
          </button>
        )}
      </div>
    </form>
  )
}
