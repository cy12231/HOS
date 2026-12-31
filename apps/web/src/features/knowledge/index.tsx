'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderOpen,
  LockKeyhole,
  FolderTree,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Tags,
  X,
  Settings2,
  UsersRound,
  MessageCircle,
  BarChart3,
} from 'lucide-react'
import { Art, titles, types, tones, type Template } from './art'
import { tree, useLoad, type Catalog, type Detail, type Editor, type Identity } from './client'
import { EditDialog } from './editor'
import { Documents, Recent } from './documents'
import { AskPanel } from './ask'
import { StatsView } from './stats'
export { BusinessLookupEntry } from './lookup'

export function KnowledgeEntry({ who }: { who: Identity }) {
  const path = who.patient ? '/patient/knowledge' : '/knowledge'
  const [open, set] = useState(false)
  const entry = useRef<HTMLButtonElement>(null)
  const own = useRef(false)
  useEffect(() => {
    const sync = () => set(location.pathname.replace(/\/$/, '') === path)
    sync()
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [path])
  function close() {
    if (own.current && history.state?.hosCenter) {
      history.back()
    } else {
      history.replaceState(null, '', who.patient ? '/patient' : '/')
      set(false)
    }
    entry.current?.focus()
  }
  return (
    <>
      <button
        ref={entry}
        title="医院知识库"
        aria-label="医院知识库"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="kb-entry"
        onClick={() => {
          own.current = true
          history.pushState({ hosCenter: true }, '', path)
          set(true)
        }}
      >
        <Art kind="BOOK" />
      </button>
      {open && createPortal(<KnowledgeAccess who={who} close={close} />, document.body)}
    </>
  )
}

type CenterProps = { who: Identity; close: () => void }

// 图标与直接访问共用权限检查。未开放时不挂载目录、文档详情或问答组件。
function KnowledgeAccess({ who, close }: CenterProps) {
  const [revision, retry] = useState(0)
  const { data, error } = useLoad<{ enabled: boolean; actions: string[] }>(
    who,
    '/capabilities',
    revision,
  )
  if (data?.enabled && data.actions.length > 0)
    return <Center who={who} close={close} actions={data.actions} />
  let reason = '正在核验知识库权限…'
  if (error) reason = error
  else if (data?.enabled) reason = '当前角色暂无知识库权限，请联系管理员。'
  else if (data) {
    if (who.patient) reason = '医院暂未向患者开放知识库。'
    else if (who.role === '超级管理员') reason = '医院暂未启用知识库。'
    else reason = '当前科室暂未开放知识库，请联系管理员。'
  }
  return (
    <AccessNotice
      reason={reason}
      pending={!data && !error}
      retry={() => retry((n) => n + 1)}
      close={close}
    />
  )
}

function useKnowledgeDialog() {
  const panel = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = panel.current!
    const title = document.title
    document.title = '知识中心 · 智慧医院'
    el.showModal()
    return () => {
      el.close()
      document.title = title
    }
  }, [])
  return panel
}

function AccessNotice({
  reason,
  pending,
  retry,
  close,
}: {
  reason: string
  pending: boolean
  retry: () => void
  close: () => void
}) {
  const panel = useKnowledgeDialog()
  return (
    <dialog
      ref={panel}
      className="kb-center kb-access"
      aria-label="医院知识中心"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="kb-empty">
        {pending ? <Art kind="BOOK" /> : <LockKeyhole size={32} />}
        <h2>医院知识库</h2>
        <p role="status">{reason}</p>
        <div className="kb-buttons">
          <button onClick={close}>返回工作台</button>
          {!pending && <button onClick={retry}>重新核验</button>}
        </div>
      </div>
    </dialog>
  )
}

function Center({ who, close, actions }: CenterProps & { actions: string[] }) {
  const panel = useKnowledgeDialog()
  const [revision, refresh] = useState(0)
  const [search, text] = useState(''),
    [q, query] = useState(''),
    [type, choose] = useState<Template | ''>('')
  const [status, filter] = useState(''),
    [page, turn] = useState(1)
  const [manage, toggle] = useState(false)
  const [askMode, showAsk] = useState(false)
  const [statsMode, showStats] = useState(false)
  const [advanced, expand] = useState(false)
  const [categoryId, category] = useState('')
  const [tagId, tag] = useState('')
  const [departmentId, department] = useState('')
  const [id, select] = useState(() => new URLSearchParams(location.search).get('base') ?? '')
  const [editor, edit] = useState<Editor & { snapshot?: Detail }>()
  const [notice, say] = useState('')
  const params = new URLSearchParams({
    q,
    type,
    page: String(page),
    pageSize: '12',
    categoryId,
    tagId,
    departmentId,
    ...(advanced ? { facets: '1' } : {}),
    ...(manage ? { manage: '1' } : {}),
    ...(status ? { active: status } : {}),
  })
  const list = useLoad<Catalog>(who, '/bases?' + params, revision)
  const detail = useLoad<Detail>(who, id ? '/bases/' + encodeURIComponent(id) : '', revision)
  const data = list.data,
    base = detail.data
  const manager = data?.canManage
  const editable = base?.actions.includes('MANAGE'),
    grant = base?.actions.includes('GRANT')
  function show(next = '') {
    select(next)
    edit(undefined)
    say('')
    history.replaceState(
      { hosCenter: history.state?.hosCenter },
      '',
      location.pathname + (next ? '?base=' + encodeURIComponent(next) : ''),
    )
    panel.current?.scrollTo(0, 0)
  }
  function switchView(admin: boolean) {
    show()
    showAsk(false)
    showStats(false)
    toggle(admin)
    choose('')
    filter('')
    category('')
    tag('')
    department('')
    expand(false)
    query('')
    text('')
    turn(1)
    refresh((n) => n + 1)
  }
  useEffect(() => {
    if (data && data.total <= (page - 1) * data.pageSize && page > 1)
      turn(Math.max(1, Math.ceil(data.total / data.pageSize)))
  }, [page, data])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => say(''), 3500)
    return () => clearTimeout(timer)
  }, [notice])
  const error = id ? detail.error : list.error
  const trigger = (kind: Editor['kind'], itemId?: string) => edit({ kind, itemId, snapshot: base })
  const canCreate = !!data?.actions.includes('MANAGE')
  const tabs = who.patient ? [] : types
  const canStats = !who.patient && actions.includes('STATS') && !!data?.actions.includes('STATS')
  const canAsk = actions.includes('ASK') && actions.includes('READ')
  return (
    <dialog
      ref={panel}
      className="kb-center"
      aria-label="医院知识中心"
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (id) show()
        else close()
      }}
    >
      <div className="kb-bar">
        <button className="kb-brand" onClick={() => switchView(false)} aria-label="知识中心首页">
          <Art kind="BOOK" />
          <b>智慧医院</b>
          <span>知识中心</span>
        </button>
        <div className="kb-nav">
          <button
            aria-pressed={!manage && !askMode && !statsMode}
            onClick={() => switchView(false)}
          >
            知识库
          </button>
          {(manager || manage) && (
            <button
              aria-pressed={manage && !askMode && !statsMode}
              onClick={() => switchView(true)}
            >
              知识库管理
            </button>
          )}
          {canAsk && (
            <button
              aria-pressed={askMode}
              onClick={() => {
                show()
                showAsk(true)
                showStats(false)
              }}
            >
              <MessageCircle size={16} />
              智能问答
            </button>
          )}
          {canStats && (
            <button
              aria-pressed={statsMode}
              onClick={() => {
                show()
                showAsk(false)
                showStats(true)
              }}
            >
              <BarChart3 size={16} />
              使用统计
            </button>
          )}
        </div>
        <div className="kb-me">
          <span>{who.name.slice(-2)}</span>
          <div>
            {who.name}
            <small>{who.role}</small>
          </div>
        </div>
        <button className="kb-back" onClick={close}>
          <ArrowLeft size={17} />
          返回工作台
        </button>
      </div>
      <div className="kb-body">
        {!askMode &&
          !statsMode &&
          (id ? (
            <button className="kb-back" onClick={() => show()}>
              <ArrowLeft size={17} />
              返回列表
            </button>
          ) : (
            <>
              <section className="kb-hero">
                <div className="kb-hero-art">
                  <Art kind="HERO" />
                </div>
                <h1>{manage ? '知识库管理' : '今天想查找什么？'}</h1>
                <form
                  role="search"
                  onSubmit={(e) => {
                    e.preventDefault()
                    query(search.trim())
                    turn(1)
                    refresh((n) => n + 1)
                  }}
                >
                  <Search />
                  <input
                    aria-label="搜索知识库"
                    maxLength={80}
                    value={search}
                    onChange={(e) => text(e.target.value)}
                    placeholder="搜索知识库、分类或标签"
                  />
                  {(q || search) && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => {
                        query('')
                        text('')
                        turn(1)
                      }}
                    >
                      <X size={18} />
                    </button>
                  )}
                  <button className="kb-primary">搜索</button>
                </form>
              </section>
              <div className="kb-line kb-heading">
                <h2>
                  {manage ? '管理列表' : type ? titles[type] : '全部知识库'}
                  {data && <span>{data.total}</span>}
                </h2>
                <div className="kb-buttons">
                  <button aria-expanded={advanced} onClick={() => expand(!advanced)}>
                    <SlidersHorizontal size={16} />
                    筛选
                  </button>
                  {manage && (
                    <select
                      aria-label="筛选状态"
                      value={status}
                      onChange={(e) => {
                        filter(e.target.value)
                        turn(1)
                      }}
                    >
                      <option value="">全部状态</option>
                      <option value="1">已启用</option>
                      <option value="0">已停用</option>
                    </select>
                  )}
                  <button
                    title="刷新目录"
                    aria-label="刷新目录"
                    onClick={() => refresh((n) => n + 1)}
                  >
                    <RefreshCw size={17} />
                  </button>
                  {canCreate && (
                    <button className="kb-primary" onClick={() => trigger('新建知识库')}>
                      <Plus size={18} />
                      新建知识库
                    </button>
                  )}
                </div>
              </div>
              {tabs.length > 0 && (
                <div className="kb-templates" aria-label="按模板筛选">
                  {tabs.map((t, i) => (
                    <button
                      key={t}
                      aria-pressed={type === t}
                      onClick={() => {
                        choose(type === t ? '' : t)
                        turn(1)
                      }}
                      style={{
                        backgroundImage:
                          'linear-gradient(125deg,' + tones[i] + '29,' + tones[i] + '0d)',
                      }}
                    >
                      <Art kind={t} />
                      <b>{titles[t]}</b>
                    </button>
                  ))}
                </div>
              )}
              {advanced && (
                <div className="kb-advanced">
                  {manage && !data?.departmentId && (
                    <select
                      aria-label="筛选科室"
                      value={departmentId}
                      onChange={(e) => {
                        department(e.target.value)
                        turn(1)
                      }}
                    >
                      <option value="">全部科室</option>
                      {data?.departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {(['categories', 'tags'] as const).map((key) => {
                    const isCategory = key === 'categories'
                    const name = isCategory ? '分类' : '标签'
                    return (
                      <select
                        key={key}
                        aria-label={'筛选' + name}
                        value={isCategory ? categoryId : tagId}
                        onChange={(e) => {
                          if (isCategory) category(e.target.value)
                          else tag(e.target.value)
                          turn(1)
                        }}
                      >
                        <option value="">{'全部' + name}</option>
                        {data?.facets?.[key].map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name} · {v.base.name}
                          </option>
                        ))}
                      </select>
                    )
                  })}
                </div>
              )}
              {(q || type || status || categoryId || tagId || departmentId) && (
                <div className="kb-filters">
                  {categoryId && '已选分类'} {tagId && '已选标签'} {departmentId && '已选科室'}
                  {q && '关键词「' + q + '」'} {type && titles[type]}{' '}
                  {status && (status === '1' ? '已启用' : '已停用')}
                  <button onClick={() => switchView(manage)}>
                    清除筛选 <X size={15} />
                  </button>
                </div>
              )}
            </>
          ))}
        {notice && (
          <div role="status" className="kb-toast">
            {notice}
          </div>
        )}
        {statsMode ? (
          canStats ? (
            <StatsView who={who} department={!!data?.departmentId} />
          ) : (
            <div className="kb-empty">
              {list.error ?? (data ? '暂无统计权限' : '正在核验权限…')}
            </div>
          )
        ) : askMode ? (
          canAsk ? (
            <AskPanel who={who} />
          ) : (
            <div className="kb-empty">暂无智能问答权限</div>
          )
        ) : error ? (
          <div className="kb-empty" role="alert">
            {error}
            <button onClick={() => refresh((n) => n + 1)}>重新加载</button>
          </div>
        ) : id ? (
          base ? (
            <section className="kb-detail">
              <div className="kb-overview">
                <Art kind={base.cover || base.type} />
                <div>
                  <h1>{base.name}</h1>
                  <p>
                    {titles[base.type]} · {base.department?.name ?? '全院'} ·{' '}
                    {base.active ? '已启用' : '已停用'}
                  </p>
                  {base.description && <p>{base.description}</p>}
                </div>
                <div className="kb-buttons">
                  {editable && (
                    <button onClick={() => trigger('编辑知识库')}>
                      <Settings2 size={16} />
                      编辑
                    </button>
                  )}
                  {grant && (
                    <button onClick={() => trigger('角色授权')}>
                      <UsersRound size={16} />
                      角色授权
                    </button>
                  )}
                  {editable && (
                    <button
                      className={base.active ? '' : 'kb-primary'}
                      onClick={() => trigger(base.active ? '停用知识库' : '启用知识库')}
                    >
                      {base.active ? '停用' : '启用'}
                    </button>
                  )}
                </div>
              </div>
              <div className="kb-columns">
                <section>
                  <div className="kb-line">
                    <h2>
                      <FolderTree />
                      分类目录
                    </h2>
                    {editable && (
                      <button onClick={() => trigger('新增分类')}>
                        <Plus size={16} />
                        新增分类
                      </button>
                    )}
                  </div>
                  {tree(base.categories).map((n) => (
                    <div key={n.id} className="kb-item">
                      <div style={{ paddingLeft: Math.min(6, n.level) * 15 }}>
                        <Folder size={17} />
                        {n.name}
                      </div>
                      {editable && (
                        <>
                          <button onClick={() => trigger('编辑分类', n.id)}>编辑</button>
                          <button onClick={() => trigger('删除分类', n.id)}>删除</button>
                        </>
                      )}
                    </div>
                  ))}
                  {!base.categories.length && <p>暂无分类</p>}
                </section>
                <section>
                  <div className="kb-line">
                    <h2>
                      <Tags />
                      标签
                    </h2>
                    {editable && (
                      <button onClick={() => trigger('新增标签')}>
                        <Plus size={16} />
                        新增标签
                      </button>
                    )}
                  </div>
                  {base.tags.map((n) => (
                    <div className="kb-item" key={n.id}>
                      <div>
                        <span className="kb-chip">{n.name}</span>
                      </div>
                      {editable && (
                        <>
                          <button onClick={() => trigger('编辑标签', n.id)}>编辑</button>
                          <button onClick={() => trigger('删除标签', n.id)}>删除</button>
                        </>
                      )}
                    </div>
                  ))}
                  {!base.tags.length && <p>暂无标签</p>}
                </section>
              </div>
              <Documents key={base.id} who={who} base={base} />
            </section>
          ) : (
            <p role="status">正在加载知识库…</p>
          )
        ) : !data ? (
          <p role="status">正在加载目录…</p>
        ) : (
          <>
            {data.items.length ? (
              <div className="kb-cards">
                {data.items.map((b) => (
                  <button key={b.id} onClick={() => show(b.id)}>
                    <div
                      className="kb-cover"
                      style={{ backgroundColor: tones[types.indexOf(b.cover || b.type)] + '18' }}
                    >
                      <Art kind={b.cover || b.type} />
                    </div>
                    <div className="kb-info">
                      <div className="kb-line">
                        <h3>{b.name}</h3>
                        {manage && (
                          <small className={b.active ? 'kb-on' : ''}>
                            {b.active ? '已启用' : '已停用'}
                          </small>
                        )}
                      </div>
                      <p>
                        {b.department?.name ?? '全院'} · {b.documentCount} 份文档
                      </p>
                      <div className="kb-tags">
                        {b.tags.slice(0, 3).map((t) => (
                          <span className="kb-chip" key={t.id}>
                            {t.name}
                          </span>
                        ))}
                      </div>
                    </div>
                    <ArrowRight size={18} />
                  </button>
                ))}
              </div>
            ) : (
              <div className="kb-empty">
                <FolderOpen size={36} />
                <h3>
                  {q || type || status
                    ? '没有符合条件的知识库'
                    : manage
                      ? '暂无可管理的知识库'
                      : '暂无可阅读的知识库'}
                </h3>
                <p>
                  {q || type || status
                    ? '请更换关键词或清除筛选。'
                    : canCreate
                      ? '新建知识库后，配置阅读授权并启用。'
                      : who.patient
                        ? '医院尚未开放患者服务资料，请稍后再来。'
                        : '请联系管理员确认知识库授权。'}
                </p>
                {manager && !manage && (
                  <button onClick={() => switchView(true)}>
                    查看管理列表 <ArrowRight size={16} />
                  </button>
                )}
              </div>
            )}
            {data.total > data.pageSize && (
              <div className="kb-pager">
                <button aria-label="上一页" disabled={page <= 1} onClick={() => turn(page - 1)}>
                  <ChevronLeft />
                </button>
                {page} / {Math.ceil(data.total / data.pageSize)}
                <button
                  aria-label="下一页"
                  disabled={page * data.pageSize >= data.total}
                  onClick={() => turn(page + 1)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
          </>
        )}
        {!id && !manage && !statsMode && !askMode && data && !error && <Recent who={who} />}
      </div>
      {editor &&
        data &&
        (!id ? canCreate : base && (editor.kind === '角色授权' ? grant : editable)) && (
          <EditDialog
            who={who}
            catalog={data}
            base={editor.snapshot}
            editor={editor}
            close={() => edit(undefined)}
            done={(next) => {
              if (editor.kind === '新建知识库') {
                toggle(true)
                turn(1)
                query('')
                text('')
                choose('')
                filter('')
                category('')
                tag('')
                department('')
                expand(false)
              }
              show(next)
              refresh((n) => n + 1)
              say(editor.kind + '成功')
              try {
                const channel = new BroadcastChannel('hos.knowledge')
                channel.postMessage('updated')
                channel.close()
              } catch {
                // 广播失败不改变已提交的保存结果。
              }
            }}
          />
        )}
    </dialog>
  )
}
