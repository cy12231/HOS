'use client'

import { useEffect, useState } from 'react'
import {
  BookOpen,
  Bot,
  History,
  LoaderCircle,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Star,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react'
import { request } from '../api'
import { message, useLoad, type Catalog, type Identity } from './client'

type Citation = {
  id: string
  locator: string
  rank: number
  excerpt: string
}

type Answer = {
  id: string
  body: string
  state: string
  citations: Citation[]
}
type ConversationItem = {
  id: string
  baseIds: string[]
  title: string
  messageCount: number
  updatedAt: string
  latest: { body: string; state: string } | null
}
type ConversationList = { items: ConversationItem[]; total: number }
type FavoriteItem = { id: string; targetType: string; title: string; createdAt: string }
type FavoriteList = { items: FavoriteItem[]; total: number }

export function AskPanel({ who }: { who: Identity }) {
  const [baseId, chooseBase] = useState('')
  const [question, setQuestion] = useState('')
  const [conversationId, setConversationId] = useState('')
  const [answer, setAnswer] = useState<Answer>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [favoritesOpen, setFavoritesOpen] = useState(false)
  const [historyRevision, refreshHistory] = useState(0)
  const [actionMessage, setActionMessage] = useState('')
  const [catalogRevision, refreshCatalog] = useState(0)
  const catalog = useLoad<Catalog>(who, '/bases?ask=1&pageSize=50&page=1', catalogRevision)
  const history = useLoad<ConversationList>(
    who,
    historyOpen ? '/conversations?page=1&pageSize=20' : '',
    historyRevision,
  )
  const favoriteList = useLoad<FavoriteList>(
    who,
    favoritesOpen ? '/favorites?page=1&pageSize=20' : '',
    historyRevision,
  )
  const bases = catalog.data?.items
  const selected = bases?.find((item) => item.id === baseId)
  const loading = !catalog.data && !catalog.error

  useEffect(() => {
    if (!bases) return
    if (!bases.some((item) => item.id === baseId)) {
      chooseBase(bases[0]?.id ?? '')
      setConversationId('')
      setAnswer(undefined)
      setActionMessage('')
    }
  }, [baseId, bases])

  async function ask() {
    const text = question.trim()
    if (!text || !selected || pending) return
    setPending(true)
    setError('')
    try {
      let activeConversation = conversationId
      const root = who.patient ? '/patient' : ''
      if (!activeConversation) {
        const created = await request<{ id: string }>(
          root + '/knowledge/conversations',
          who,
          'POST',
          { title: '知识库智能问答', baseIds: [baseId] },
        )
        activeConversation = created.id
        setConversationId(activeConversation)
      }
      const result = await request<Answer>(
        root + '/knowledge/conversations/' + encodeURIComponent(activeConversation) + '/messages',
        who,
        'POST',
        { requestId: crypto.randomUUID(), question: text, baseIds: [selected.id] },
      )
      setAnswer(result)
      setQuestion('')
    } catch (cause) {
      setError(message(cause))
    } finally {
      setPending(false)
    }
  }

  async function loadConversation({ id, baseIds }: ConversationItem) {
    setPending(true)
    setError('')
    try {
      const root = who.patient ? '/patient' : ''
      const result = await request<{ items: Answer[] }>(
        root +
          '/knowledge/conversations/' +
          encodeURIComponent(id) +
          '/messages?page=1&pageSize=50',
        who,
      )
      const latest = result.items.at(-1)
      if (latest) {
        const source = bases?.find((item) => baseIds.includes(item.id))
        if (source) chooseBase(source.id)
        setConversationId(id)
        setAnswer(latest)
      }
    } catch (cause) {
      setError(message(cause))
    } finally {
      setPending(false)
    }
  }

  async function removeConversation(id: string) {
    try {
      const root = who.patient ? '/patient' : ''
      await request(root + '/knowledge/conversations/' + encodeURIComponent(id), who, 'DELETE')
      if (conversationId === id) {
        setConversationId('')
        setAnswer(undefined)
      }
      refreshHistory((value) => value + 1)
    } catch (cause) {
      setError(message(cause))
    }
  }

  async function rate(rating: 'HELPFUL' | 'NOT_HELPFUL') {
    if (!conversationId || !answer) return
    try {
      const root = who.patient ? '/patient' : ''
      await request(
        root +
          '/knowledge/conversations/' +
          encodeURIComponent(conversationId) +
          '/messages/' +
          encodeURIComponent(answer.id) +
          '/feedback',
        who,
        'PUT',
        { rating },
      )
      setActionMessage(rating === 'HELPFUL' ? '感谢你的肯定' : '已记录改进建议')
    } catch (cause) {
      setError(message(cause))
    }
  }

  async function favorite() {
    if (!answer) return
    try {
      const root = who.patient ? '/patient' : ''
      await request(root + '/knowledge/favorites', who, 'POST', {
        targetType: 'MESSAGE',
        messageId: answer.id,
      })
      setActionMessage('回答已收藏')
      refreshHistory((value) => value + 1)
    } catch (cause) {
      setError(message(cause))
    }
  }

  async function removeFavorite(id: string) {
    try {
      const root = who.patient ? '/patient' : ''
      await request(root + '/knowledge/favorites/' + encodeURIComponent(id), who, 'DELETE')
      refreshHistory((value) => value + 1)
    } catch (cause) {
      setError(message(cause))
    }
  }

  return (
    <section className="kb-ask" aria-label="知识库智能问答">
      <div className="kb-ask-head">
        <div>
          <div className="kb-ask-title">
            <MessageCircle size={22} />
            <h2>知识库智能问答</h2>
          </div>
          <p>回答仅引用当前账号有权访问且已发布的知识文档。</p>
        </div>
        <ShieldCheck size={28} aria-label="权限校验已启用" />
      </div>
      <div className="kb-ask-toolbar">
        <button
          aria-pressed={historyOpen}
          onClick={() => {
            setHistoryOpen(!historyOpen)
            setFavoritesOpen(false)
          }}
        >
          <History size={16} />
          问答历史
        </button>
        <button
          aria-pressed={favoritesOpen}
          onClick={() => {
            setFavoritesOpen(!favoritesOpen)
            setHistoryOpen(false)
          }}
        >
          <Star size={16} />
          我的收藏
        </button>
      </div>
      {historyOpen && (
        <section className="kb-ask-list">
          <h3>问答历史</h3>
          {history.data?.items.length ? (
            history.data.items.map((item) => (
              <div className="kb-ask-list-row" key={item.id}>
                <button disabled={pending} onClick={() => void loadConversation(item)}>
                  <b>{item.title}</b>
                  <small>
                    {item.messageCount} 条回答 · {new Date(item.updatedAt).toLocaleString('zh-CN')}
                  </small>
                </button>
                <button aria-label="删除会话" onClick={() => void removeConversation(item.id)}>
                  <Trash2 size={16} />
                </button>
              </div>
            ))
          ) : (
            <p>暂无问答历史</p>
          )}
        </section>
      )}
      {favoritesOpen && (
        <section className="kb-ask-list">
          <h3>我的收藏</h3>
          {favoriteList.data?.items.length ? (
            favoriteList.data.items.map((item) => (
              <div className="kb-ask-list-row" key={item.id}>
                <span>
                  <Star size={16} /> {item.title}
                </span>
                <button aria-label="取消收藏" onClick={() => void removeFavorite(item.id)}>
                  <Trash2 size={16} />
                </button>
              </div>
            ))
          ) : (
            <p>暂无收藏内容</p>
          )}
        </section>
      )}
      <div className="kb-ask-label">
        <label htmlFor="kb-ask-source">
          <BookOpen size={17} />
          选择知识库
        </label>
        {bases?.length ? (
          <select
            id="kb-ask-source"
            value={baseId}
            onChange={(event) => {
              chooseBase(event.target.value)
              setConversationId('')
              setAnswer(undefined)
              setActionMessage('')
              setError('')
            }}
            disabled={pending}
          >
            {bases.map((base) => (
              <option key={base.id} value={base.id}>
                {base.name}
              </option>
            ))}
          </select>
        ) : (
          <span role="status">
            {loading ? '正在加载知识库…' : catalog.error ? '知识库加载失败' : '暂无可提问的知识库'}
          </span>
        )}
        <button
          type="button"
          disabled={loading || pending}
          onClick={() => refreshCatalog((n) => n + 1)}
        >
          <RefreshCw size={16} />
          刷新列表
        </button>
      </div>
      {catalog.error ? (
        <p className="kb-ask-error" role="alert">
          {catalog.error}
        </p>
      ) : bases?.length === 0 ? (
        <p className="kb-ask-hint">
          {who.patient
            ? '医院暂未开放可提问的患者服务知识库。你可以先输入问题，开放后点击“刷新列表”再发送。'
            : '请联系知识库管理员确认已启用知识库，并授予阅读和问答权限。你可以先输入问题，授权后刷新列表。'}
        </p>
      ) : selected?.documentCount === 0 ? (
        <p className="kb-ask-hint">
          这个知识库暂无可引用的已发布文档，请选择其他知识库或稍后再试。
        </p>
      ) : null}
      <form
        className="kb-ask-form"
        onSubmit={(event) => {
          event.preventDefault()
          void ask()
        }}
      >
        <textarea
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          aria-label="输入问题"
          placeholder={
            who.patient ? '想了解什么？例如，如何查看我的挂号记录？' : '请输入要查询的问题'
          }
          maxLength={1000}
          rows={4}
          disabled={pending}
        />
        <div className="kb-ask-actions">
          <small>{question.length}/1000</small>
          <button
            className="kb-primary"
            type="submit"
            disabled={pending || !selected || !question.trim()}
          >
            {pending ? <LoaderCircle className="kb-spin" size={17} /> : <Send size={17} />}
            {pending ? '正在检索并生成回答' : '发送问题'}
          </button>
        </div>
      </form>
      {error && (
        <p className="kb-ask-error" role="alert">
          {error}
        </p>
      )}
      {!answer && !error && !!selected?.documentCount && (
        <div className="kb-ask-empty">
          <Bot size={34} />
          <p>输入问题后，系统会从已发布文档中检索依据并返回引用。</p>
        </div>
      )}
      {answer && (
        <article className="kb-ask-answer">
          <div className="kb-ask-answer-title">
            <Bot size={19} />
            <b>回答</b>
            <span>{answer.state === 'COMPLETED' ? '已完成' : answer.state}</span>
          </div>
          <div className="kb-ask-body">{answer.body}</div>
          <div className="kb-ask-feedback">
            <span>这个回答对你有帮助吗？</span>
            <button onClick={() => void rate('HELPFUL')}>
              <ThumbsUp size={16} />
              有帮助
            </button>
            <button onClick={() => void rate('NOT_HELPFUL')}>
              <ThumbsDown size={16} />
              需改进
            </button>
            <button onClick={() => void favorite()}>
              <Star size={16} />
              收藏
            </button>
          </div>
          <div className="kb-ask-citations">
            <b>引用依据</b>
            {answer.citations.length ? (
              answer.citations.map((citation) => (
                <details key={citation.id}>
                  <summary>
                    {citation.rank}. {citation.locator}
                  </summary>
                  <p>{citation.excerpt}</p>
                </details>
              ))
            ) : (
              <p>本次回答没有匹配到已发布文档。</p>
            )}
          </div>
        </article>
      )}
      {actionMessage && (
        <p className="kb-ask-action-message" role="status">
          {actionMessage}
        </p>
      )}
    </section>
  )
}
