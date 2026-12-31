'use client'

import { useEffect, useState } from 'react'
import { BookOpen, LoaderCircle, Search, X } from 'lucide-react'
import { ApiError, request } from '../api'
import { useHospital } from '../model'

type LookupResult = {
  kind: string
  readOnly: boolean
  answer: string
  citations: Array<{
    documentId?: string
    title?: string
    heading?: string | null
    pageNo?: number | null
  }>
}

const roleKinds: Record<string, Array<{ kind: string; label: string }>> = {
  医生: [{ kind: 'MEDICAL', label: '医疗知识' }],
  护士: [{ kind: 'NURSING', label: '护理知识' }],
  收费员: [{ kind: 'BILLING', label: '收费知识' }],
  科室主任: [
    { kind: 'DEPARTMENT', label: '科室知识' },
    { kind: 'HOSPITAL', label: '医院知识' },
  ],
  超级管理员: [
    { kind: 'HOSPITAL', label: '医院知识' },
    { kind: 'DEPARTMENT', label: '科室知识' },
    { kind: 'MEDICAL', label: '医疗知识' },
    { kind: 'NURSING', label: '护理知识' },
    { kind: 'BILLING', label: '收费知识' },
  ],
}

export function BusinessLookupEntry() {
  const { data, user, page } = useHospital()
  const options = roleKinds[user.role] ?? []
  const [kind, setKind] = useState(options[0]?.kind ?? '')
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [result, setResult] = useState<LookupResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => setKind(options[0]?.kind ?? ''), [user.role])
  const roleConfig = options.find((item) => item.kind === kind) ?? options[0]
  if (!data.knowledgeEnabled || !roleConfig) return null
  const selected = roleConfig

  async function submit() {
    const text = question.trim()
    if (!text || busy) return
    setBusy(true)
    setError('')
    try {
      const value = await request<LookupResult>(
        '/knowledge/lookups/' + selected.kind,
        data,
        'POST',
        {
          question: text,
          context: { page, departmentId: user.dept },
        },
      )
      setResult(value)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '知识查询失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        className="icon kb-business-entry"
        title={'查询' + selected.label}
        aria-label={'查询' + selected.label}
        onClick={() => {
          setOpen(true)
          setError('')
        }}
      >
        <BookOpen />
      </button>
      {open && (
        <div
          className="kb-business-backdrop"
          role="presentation"
          onMouseDown={() => setOpen(false)}
        >
          <section
            className="kb-business-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kb-business-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <h2 id="kb-business-title">业务知识查询</h2>
                <p>当前范围：{selected.label}。查询结果仅供参考，不会修改医疗或收费记录。</p>
              </div>
              <button className="icon" aria-label="关闭" onClick={() => setOpen(false)}>
                <X />
              </button>
            </header>
            <div className="kb-business-form">
              {options.length > 1 && (
                <label className="kb-business-kind">
                  查询范围
                  <select value={selected.kind} onChange={(event) => setKind(event.target.value)}>
                    {options.map((item) => (
                      <option key={item.kind} value={item.kind}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <textarea
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder={'请输入要查询的' + selected.label + '问题'}
                maxLength={1000}
                rows={4}
              />
              <button
                className="primary"
                disabled={busy || !question.trim()}
                onClick={() => void submit()}
              >
                {busy ? <LoaderCircle className="kb-spin" size={18} /> : <Search size={18} />}
                {busy ? '查询中…' : '查询知识'}
              </button>
            </div>
            {error && (
              <p className="kb-business-error" role="alert">
                {error}
              </p>
            )}
            {result && (
              <article className="kb-business-result">
                <div className="kb-business-result-title">
                  <strong>查询结果</strong>
                  <span>只读</span>
                </div>
                <p>{result.answer || '未检索到匹配内容，请换一种问法。'}</p>
                {result.citations.length > 0 && (
                  <div className="kb-business-citations">
                    <b>参考文档</b>
                    {result.citations.map((item, index) => (
                      <small key={(item.documentId ?? 'citation') + index}>
                        {item.title ?? '知识文档'}
                        {item.heading ? ' · ' + item.heading : ''}
                        {item.pageNo ? ' · 第' + item.pageNo + '页' : ''}
                      </small>
                    ))}
                  </div>
                )}
              </article>
            )}
          </section>
        </div>
      )}
    </>
  )
}
