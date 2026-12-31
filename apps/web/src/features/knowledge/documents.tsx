import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FileText, UploadCloud, BookOpen, History, X, Download } from 'lucide-react'
import { request } from '../api'
import { useLoad, tree, message, type Detail, type Identity } from './client'
import { UploadForm } from './upload'

type Version = {
  id: string
  revision: number
  extension: string
  source?: string
  summary?: string
  bytes?: number
  reviewState: string
  processState: string
  createdAt?: string
  publisher?: string
  sourceVersion?: string
  expiresAt?: string
}
type Row = {
  id: string
  title: string
  category: string
  tags: string[]
  file: Version
  version: number
  canPreview: boolean
  canDownload: boolean
  canUpdate: boolean
  canSubmit?: boolean
  canWithdraw?: boolean
  canDelete: boolean
  deletedAt?: string
}
type Page<T> = { total: number; items: T[]; pageSize: number }
type Reading = { title: string; revision: number; versionId: string; lastReadAt: string }
type ReviewItem = {
  id: string
  title: string
  category: string
  revision: number
  reviewState: string
  processState: string
  bytes: number
  createdAt: string
}
const states: Record<string, string> = {
  QUEUED: '待处理',
  PARSING: '解析中',
  INDEXING: '生成索引',
  READY: '已就绪',
  FAILED: '处理失败',
}
const reviews: Record<string, string> = {
  DRAFT: '草稿',
  IN_REVIEW: '审核中',
  APPROVED: '已通过',
  REJECTED: '已驳回',
  PUBLISHED: '已发布',
  WITHDRAWN: '已撤回',
  EXPIRED: '已失效',
}
const views = { published: '已发布', mine: '我的投稿', manage: '文档管理', trash: '回收站' }
type View = keyof typeof views
const time = (v: string) => new Date(v).toLocaleString('zh-CN', { hour12: false })

function Dialog({
  title,
  close,
  busy,
  children,
}: {
  title: string
  close: () => void
  busy?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="kb-dialog kd-dialog"
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <div className="kb-line">
        <h2>{title}</h2>
        <button disabled={busy} aria-label="关闭弹窗" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  )
}

function Preview({ who, id, close }: { who: Identity; id: string; close: () => void }) {
  const { data, error } = useLoad<{ title: string; text: string; revision: number }>(
    who,
    '/versions/' + id + '/preview',
    0,
  )
  return (
    <Dialog title="文档预览" close={close}>
      {error ? (
        <p role="alert">{error}</p>
      ) : data ? (
        <>
          <h3>
            {data.title} · 第 {data.revision} 版
          </h3>
          <p>纯文本预览，不显示原件中的图片与版式。</p>
          <article className="kd-page">{data.text}</article>
        </>
      ) : (
        <p>正在加载预览…</p>
      )}
    </Dialog>
  )
}

function DownloadButton({ who, file, title }: { who: Identity; file: Version; title: string }) {
  const [busy, set] = useState(false)
  const [error, warn] = useState('')
  async function download() {
    if (
      !window.confirm(
        '确认下载《' +
          title +
          '》第 ' +
          file.revision +
          ' 版原件？下载后无法远程收回，请妥善保管。',
      )
    )
      return
    set(true)
    warn('')
    try {
      const res = await fetch(
        '/api/v1' +
          (who.patient ? '/patient' : '') +
          '/knowledge/versions/' +
          file.id +
          '/download',
        {
          cache: 'no-store',
          headers: { 'X-Context-Version': String(who.version), 'X-CSRF-Token': who.csrf },
          signal: AbortSignal.timeout(60000),
        },
      )
      if (!res.ok || !res.headers.get('content-type')?.includes('application/octet-stream')) {
        const body = await res.json().catch(() => null)
        warn(body?.message ?? '下载失败，请刷新权限后重试')
        return
      }
      const link = document.createElement('a')
      const href = URL.createObjectURL(await res.blob())
      link.href = href
      link.download = title + '-第' + file.revision + '版.' + file.extension
      link.click()
      setTimeout(() => URL.revokeObjectURL(href), 60000)
    } catch {
      warn('下载失败，请检查网络后重试')
    } finally {
      set(false)
    }
  }
  return (
    <>
      <button disabled={busy} onClick={download}>
        <Download size={15} />
        {busy ? '下载中…' : '下载'}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  )
}

function FileInfo({ file }: { file: Version }) {
  return (
    <div className="kd-info">
      <span>第 {file.revision} 版</span>
      <span>
        {file.extension.toUpperCase()}
        {file.bytes ? ' · ' + Math.ceil(file.bytes / 1024) + ' 千字节' : ''}
      </span>
      <span>{reviews[file.reviewState] ?? '未发布'}</span>
      <span className="kb-chip">{states[file.processState] ?? '待处理'}</span>
      {file.createdAt && <span>{time(file.createdAt)}</span>}
    </div>
  )
}

function Versions({
  who,
  row,
  open,
  close,
}: {
  who: Identity
  row: Row
  open: (id: string) => void
  close: () => void
}) {
  const { data, error } = useLoad<{ items: Version[] }>(
    who,
    '/documents/' + row.id + '/versions',
    0,
  )
  return (
    <Dialog title="版本记录" close={close}>
      <h3>{row.title}</h3>
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p>正在查询…</p>
      ) : (
        data.items.map((file) => (
          <div key={file.id} className="kd-entry">
            <FileInfo file={file} />
            {file.summary && <p>{file.summary}</p>}
            <p>
              {[
                file.publisher,
                file.source,
                file.sourceVersion,
                file.expiresAt && '有效期至 ' + time(file.expiresAt),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div className="kb-buttons">
              <button onClick={() => open(file.id)}>预览</button>
              {row.canDownload && <DownloadButton who={who} file={file} title={row.title} />}
            </div>
          </div>
        ))
      )}
    </Dialog>
  )
}

function Pager({
  page,
  data,
  turn,
}: {
  page: number
  data: Page<unknown>
  turn: (p: number) => void
}) {
  const max = Math.max(1, Math.ceil(data.total / data.pageSize))
  if (max === 1 && page === 1) return null
  return (
    <div className="kb-pager">
      <button disabled={page <= 1} onClick={() => turn(page - 1)}>
        上一页
      </button>
      {page} / {max}
      <button disabled={page >= max} onClick={() => turn(page + 1)}>
        下一页
      </button>
    </div>
  )
}

export function Recent({ who }: { who: Identity }) {
  const [page, turn] = useState(1)
  const [id, open] = useState('')
  const [revision, refresh] = useState(0)
  const { data, error } = useLoad<Page<Reading>>(who, '/reads?pageSize=6&page=' + page, revision)
  return (
    <section className="kd-section">
      <h2>最近阅读</h2>
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p>正在加载…</p>
      ) : (
        <>
          {!data.items.length && <p>本页暂无可阅读的记录。</p>}
          <div className="kd-recent">
            {data.items.map((r) => (
              <button key={r.versionId} onClick={() => open(r.versionId)}>
                <FileText />
                <span>
                  {r.title}
                  <small>
                    第 {r.revision} 版 · {time(r.lastReadAt)}
                  </small>
                </span>
              </button>
            ))}
          </div>
          <Pager data={data} page={page} turn={turn} />
        </>
      )}
      {id && (
        <Preview
          id={id}
          who={who}
          close={() => {
            open('')
            refresh((n) => n + 1)
          }}
        />
      )}
    </section>
  )
}

function ReviewPanel({ who, base, refresh }: { who: Identity; base: Detail; refresh: () => void }) {
  const [revision, reload] = useState(0)
  const [notice, say] = useState('')
  const [error, warn] = useState('')
  const { data } = useLoad<{ items: ReviewItem[] }>(
    who,
    '/reviews?baseId=' + base.id + '&status=IN_REVIEW',
    revision,
  )
  if (!base.actions.includes('REVIEW') && !base.actions.includes('PUBLISH')) return null
  async function decide(row: ReviewItem, action: 'APPROVE' | 'REJECT') {
    const comment = action === 'REJECT' ? (window.prompt('请输入驳回原因') ?? '') : ''
    if (action === 'REJECT' && !comment.trim()) return
    try {
      await request('/knowledge/versions/' + row.id + '/review', who, 'POST', {
        action,
        audience: 'STAFF',
        comment,
      })
      say(action === 'APPROVE' ? '审核已通过' : '文档已驳回')
      reload((n) => n + 1)
      refresh()
    } catch (e) {
      warn(message(e))
    }
  }
  async function publishItem(row: ReviewItem) {
    const audience = window.confirm('是否同时向患者开放？') ? 'PATIENT' : 'STAFF'
    try {
      await request('/knowledge/versions/' + row.id + '/publish', who, 'POST', { audience })
      say('文档已发布')
      reload((n) => n + 1)
      refresh()
    } catch (e) {
      warn(message(e))
    }
  }
  return (
    <section className="kd-section kd-review">
      <div className="kb-line">
        <h2>待审核文档</h2>
        <span>{data?.items.length ?? 0} 份</span>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {!data ? (
        <p>正在加载审核列表…</p>
      ) : data.items.length === 0 ? (
        <p>暂无待审核文档。</p>
      ) : (
        data.items.map((row) => (
          <div className="kd-row" key={row.id}>
            <FileText size={26} />
            <div>
              <h3>{row.title}</h3>
              <p>
                {row.category} · 第 {row.revision} 版 ·{' '}
                {reviews[row.reviewState] ?? row.reviewState}
              </p>
            </div>
            <div className="kb-buttons">
              {base.actions.includes('REVIEW') && (
                <>
                  <button onClick={() => decide(row, 'APPROVE')}>通过</button>
                  <button onClick={() => decide(row, 'REJECT')}>驳回</button>
                </>
              )}
              {base.actions.includes('PUBLISH') && (
                <button className="kb-primary" onClick={() => publishItem(row)}>
                  发布
                </button>
              )}
            </div>
          </div>
        ))
      )}
    </section>
  )
}

export function Documents({ base, who }: { base: Detail; who: Identity }) {
  const manage = base.actions.includes('MANAGE'),
    write = base.actions.includes('CONTRIBUTE'),
    read = base.actions.includes('READ')
  const allowed = { published: read, mine: write, manage, trash: manage || write }
  const [tab, choose] = useState<View>(read ? 'published' : write ? 'mine' : 'manage')
  const view = allowed[tab] ? tab : read ? 'published' : write ? 'mine' : 'manage'
  const [filters, set] = useState({ q: '', categoryId: '', tagId: '', state: '' })
  const [page, turn] = useState(1)
  const [revision, refresh] = useState(0)
  const [preview, open] = useState('')
  const [history, show] = useState<Row>()
  const [upload, edit] = useState<Row | 'new'>()
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const [notice, say] = useState('')
  const query = new URLSearchParams({
    baseId: base.id,
    view,
    ...filters,
    page: String(page),
    state: view === 'published' ? '' : filters.state,
  })
  const { data, error: problem } = useLoad<Page<Row>>(
    who,
    allowed[view] ? '/documents?' + query : '',
    revision,
  )
  function filter(changes: Partial<typeof filters>) {
    set({ ...filters, ...changes })
    turn(1)
  }
  function change(next: View) {
    choose(next)
    filter({ q: '', categoryId: '', tagId: '', state: '' })
    warn('')
    say('')
  }
  function reload() {
    refresh((n) => n + 1)
    try {
      const channel = new BroadcastChannel('hos.knowledge')
      channel.postMessage('documents')
      channel.close()
    } catch {
      /* 其他页面在聚焦时会重新获取权限。 */
    }
  }
  function finish() {
    edit(undefined)
    change('mine')
    reload()
  }
  async function remove(row: Row) {
    const restore = view === 'trash'
    if (
      !window.confirm(
        '《' +
          row.title +
          '》' +
          (restore
            ? '将恢复为草稿，重新审核发布后才对读者开放。确认恢复？'
            : '将移入回收站，立即停止公开阅读和下载。确认删除？'),
      )
    )
      return
    setBusy(true)
    warn('')
    say('')
    try {
      await request(
        '/knowledge/documents/' + row.id + (restore ? '/restore' : ''),
        who,
        restore ? 'POST' : 'DELETE',
        { expectedVersion: row.version },
      )
      say(restore ? '文档已恢复为草稿' : '文档已移入回收站')
      if (data?.items.length === 1 && page > 1) turn(page - 1)
      reload()
    } catch (e) {
      warn(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function rebuild(row: Row) {
    if (
      !window.confirm(
        '将为《' + row.title + '》创建新的索引批次，当前已发布版本仍保持可读。确认继续？',
      )
    )
      return
    setBusy(true)
    warn('')
    say('')
    try {
      await request('/knowledge/versions/' + row.file.id + '/reindex', who, 'POST', {})
      say('已创建索引任务，页面会自动刷新处理状态')
      reload()
    } catch (e) {
      warn(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function submitReview(row: Row) {
    if (!window.confirm('确认提交《' + row.title + '》审核？')) return
    setBusy(true)
    warn('')
    try {
      await request('/knowledge/versions/' + row.file.id + '/submit', who, 'POST', {
        expectedVersion: row.version,
      })
      say('已提交审核')
      reload()
    } catch (e) {
      warn(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function withdraw(row: Row) {
    if (!window.confirm('撤回后读者将无法继续查看，确认撤回？')) return
    setBusy(true)
    warn('')
    try {
      await request('/knowledge/versions/' + row.file.id + '/withdraw', who, 'POST', {
        expectedVersion: row.version,
      })
      say('已撤回发布')
      reload()
    } catch (e) {
      warn(message(e))
    } finally {
      setBusy(false)
    }
  }
  if (!allowed[view]) return null
  return (
    <section className="kd-section">
      <div className="kb-line">
        <h2>知识文档</h2>
        {write && (
          <button
            className="kb-primary"
            disabled={!base.categories.length}
            onClick={() => edit('new')}
          >
            <UploadCloud size={17} />
            上传文档
          </button>
        )}
      </div>
      {write && !base.categories.length && (
        <p>请先{manage ? '新增分类' : '联系管理员添加分类'}，再上传文档。</p>
      )}
      {manage && !write && (
        <p>
          {base.active
            ? '若需上传文档，请在「角色授权」中为相应角色开放投稿权限。'
            : '请配置分类及角色授权，并启用知识库后再上传文档。'}
        </p>
      )}
      <div className="kb-buttons kd-tabs">
        {(Object.keys(views) as View[])
          .filter((k) => allowed[k])
          .map((k) => (
            <button key={k} aria-pressed={k === view} onClick={() => change(k)}>
              {views[k]}
            </button>
          ))}
      </div>
      <div className="kb-advanced">
        <input
          type="search"
          aria-label="搜索文档标题"
          placeholder="搜索文档标题"
          value={filters.q}
          maxLength={120}
          onChange={(e) => filter({ q: e.target.value })}
        />
        <select
          aria-label="文档分类"
          value={filters.categoryId}
          onChange={(e) => filter({ categoryId: e.target.value })}
        >
          <option value="">全部分类</option>
          {tree(base.categories).map((c) => (
            <option key={c.id} value={c.id}>
              {'　'.repeat(c.level)}
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="文档标签"
          value={filters.tagId}
          onChange={(e) => filter({ tagId: e.target.value })}
        >
          <option value="">全部标签</option>
          {base.tags.map((t) => (
            <option value={t.id} key={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        {view !== 'published' && (
          <select
            aria-label="文档处理状态"
            value={filters.state}
            onChange={(e) => filter({ state: e.target.value })}
          >
            <option value="">全部处理状态</option>
            {Object.entries(states).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {(problem || error) && (
        <p role="alert">
          {problem || error}
          <button
            onClick={() => {
              warn('')
              reload()
            }}
          >
            刷新列表
          </button>
        </p>
      )}
      {!data && !problem ? (
        <p role="status">正在加载文档…</p>
      ) : (
        data && (
          <>
            {data.items.length === 0 ? (
              <div className="kb-empty">
                <BookOpen />
                {Object.values(filters).some(Boolean)
                  ? '未找到符合条件的文档'
                  : view === 'published'
                    ? '暂无已发布文档'
                    : view === 'trash'
                      ? '回收站为空'
                      : '暂无文档'}
              </div>
            ) : (
              <p>共 {data.total} 份文档</p>
            )}
            {data.items.map((r) => (
              <div className="kd-row" key={r.id}>
                <FileText size={26} />
                <div>
                  <h3>{r.title}</h3>
                  <FileInfo file={r.file} />
                  <p>{[r.category, ...r.tags].join(' · ')}</p>
                  {r.file.summary && <p>{r.file.summary}</p>}
                </div>
                <div className="kb-buttons">
                  {r.canPreview && <button onClick={() => open(r.file.id)}>预览</button>}
                  {r.canDownload && <DownloadButton who={who} file={r.file} title={r.title} />}
                  {r.canUpdate && (
                    <>
                      <button onClick={() => show(r)}>
                        <History size={15} />
                        版本记录
                      </button>
                      <button onClick={() => edit(r)}>上传新版</button>
                    </>
                  )}
                  {r.canUpdate && r.file.processState === 'FAILED' && (
                    <button disabled={busy} onClick={() => rebuild(r)}>
                      重新索引
                    </button>
                  )}
                  {r.canSubmit && (
                    <button disabled={busy} onClick={() => submitReview(r)}>
                      提交审核
                    </button>
                  )}
                  {r.canWithdraw && (
                    <button disabled={busy} onClick={() => withdraw(r)}>
                      撤回发布
                    </button>
                  )}
                  {r.canDelete && (
                    <button disabled={busy} onClick={() => remove(r)}>
                      {view === 'trash' ? '恢复' : '删除'}
                    </button>
                  )}
                </div>
              </div>
            ))}
            <Pager page={page} turn={turn} data={data} />
          </>
        )
      )}
      {base.actions.includes('REVIEW') || base.actions.includes('PUBLISH') ? (
        <ReviewPanel who={who} base={base} refresh={reload} />
      ) : null}
      {upload && write && (
        <Dialog
          title={upload === 'new' ? '上传文档' : '上传新版'}
          busy={busy}
          close={() => {
            edit(undefined)
            reload()
          }}
        >
          <UploadForm
            who={who}
            base={base}
            target={upload === 'new' ? undefined : upload}
            busy={busy}
            setBusy={setBusy}
            done={finish}
          />
        </Dialog>
      )}
      {history && write && (
        <Versions who={who} row={history} open={open} close={() => show(undefined)} />
      )}
      {preview && <Preview who={who} id={preview} close={() => open('')} />}
    </section>
  )
}
