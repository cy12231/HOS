import { useEffect, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import { request, ApiError } from '../api'
import { titles, types, type Template } from './art'
import {
  message,
  tree,
  useLoad,
  type Catalog,
  type Detail,
  type Editor,
  type Identity,
} from './client'

const roles: Record<string, string> = {
  SUPER_ADMIN: '超级管理员',
  DEPARTMENT_DIRECTOR: '科室主任',
  DOCTOR: '医生',
  NURSE: '护士',
  CASHIER: '收费员',
  PATIENT: '患者',
}
const actions: Record<string, string> = {
  READ: '阅读',
  DOWNLOAD: '下载',
  ASK: '问答',
  CONTRIBUTE: '投稿',
  REVIEW: '审核',
  PUBLISH: '发布',
}
type Rule = {
  subjectType: 'STAFF' | 'PATIENT'
  roleCode: string | null
  departmentId: string | null
  action: string
  effect: 'ALLOW' | 'DENY'
}
type Grants = { options: Record<string, string[]>; rules: Rule[]; version: number }
type Props = {
  who: Identity
  catalog: Catalog
  base?: Detail
  editor: Editor
  close: () => void
  done: (id: string) => void
}
export function EditDialog(props: Props) {
  const {
    who,
    editor: { kind },
    base,
    close,
  } = props
  const box = useRef<HTMLDialogElement>(null)
  const grant = kind === '角色授权'
  const { data, error } = useLoad<Grants>(
    who,
    grant ? '/bases/' + base?.id + '/permissions' : '',
    0,
  )
  useEffect(() => {
    const el = box.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={box}
      className="kb-dialog"
      aria-labelledby="kb-dialog-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="kb-line">
        <h2 id="kb-dialog-title">{kind}</h2>
        <button aria-label="关闭弹窗" onClick={close}>
          <X />
        </button>
      </div>
      {grant && !data ? (
        <p role="status">{error ?? '正在加载授权…'}</p>
      ) : (
        <EditForm {...props} grants={data} />
      )}
    </dialog>
  )
}
function EditForm({
  who,
  catalog,
  base,
  editor: { kind, itemId },
  close,
  done,
  grants,
}: Props & { grants?: Grants }) {
  const create = kind === '新建知识库',
    meta = create || kind === '编辑知识库',
    status = kind === '启用知识库' || kind === '停用知识库'
  const category = kind.endsWith('分类'),
    remove = kind.startsWith('删除')
  const item = (category ? base?.categories : base?.tags)?.find((n) => n.id === itemId)
  const node = base?.categories.find((n) => n.id === itemId)
  const [type, setType] = useState<Template>(
    base?.type ?? (catalog.departmentId ? 'DEPARTMENT' : 'HOSPITAL'),
  )
  const [department, choose] = useState(base?.departmentId ?? catalog.departmentId ?? '')
  const [rules, change] = useState(grants?.rules ?? [])
  const [grantVersion] = useState(grants?.version)
  const [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const submission = useRef({ body: '', key: '' })
  const locked = !!catalog.departmentId
  const path = '/bases/' + base?.id
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const name = String(form.get('name') ?? '').trim()
    let url = path,
      method = 'PATCH'
    let body: Record<string, unknown> = { expectedVersion: base?.version }
    if (meta) {
      body = {
        ...body,
        name,
        description: form.get('description'),
        cover: form.get('cover') || type,
      }
      if (create) {
        url = '/bases'
        method = 'POST'
        body = {
          ...body,
          type,
          departmentId: type === 'PATIENT_SERVICE' ? null : department || null,
          tags: String(form.get('tags'))
            .split(/[，,、]/)
            .map((x) => x.trim())
            .filter(Boolean),
        }
      }
    } else if (grants) {
      url += '/permissions'
      method = 'PUT'
      body = { expectedVersion: grantVersion, rules }
    } else if (status) {
      url += '/status'
      method = 'POST'
      body.active = !base?.active
    } else {
      const resource = category ? '/categories' : '/tags'
      url = itemId ? resource + '/' + itemId : path + resource
      method = remove ? 'DELETE' : itemId ? 'PATCH' : 'POST'
      if (!remove)
        body = {
          ...body,
          name,
          ...(category
            ? { parentId: form.get('parentId') || null, sort: Number(form.get('sort')) }
            : {}),
        }
    }
    wait(true)
    fail('')
    try {
      if (create && submission.current.body !== JSON.stringify(body))
        submission.current = { body: JSON.stringify(body), key: crypto.randomUUID() }
      const result = await request<{ id: string }>(
        '/knowledge' + url,
        who,
        method,
        body,
        AbortSignal.timeout(15000),
        create ? submission.current.key : undefined,
      )
      done(result.id)
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.message.includes('刷新'))
        fail('资料已变更，请关闭弹窗并刷新后重新操作。')
      else fail(message(e))
    } finally {
      wait(false)
    }
  }
  const deptOptions = catalog.departments.map((d) => (
    <option key={d.id} value={d.id}>
      {d.name}
    </option>
  ))
  return (
    <form onSubmit={save}>
      {meta ? (
        <>
          <label>
            知识库名称
            <input
              required
              name="name"
              maxLength={50}
              defaultValue={base?.name}
              placeholder="请输入知识库名称"
            />
          </label>
          <div className="kb-fields">
            <label>
              模板
              <select
                disabled={!create}
                value={type}
                onChange={(e) => setType(e.target.value as Template)}
              >
                {types
                  .filter((k) => !locked || k !== 'PATIENT_SERVICE')
                  .map((k) => (
                    <option key={k} value={k}>
                      {titles[k]}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              归属范围
              <select
                disabled={!create || locked || type === 'PATIENT_SERVICE'}
                required={type === 'DEPARTMENT'}
                value={type === 'PATIENT_SERVICE' ? '' : department}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">{type === 'DEPARTMENT' ? '请选择科室' : '全院'}</option>
                {deptOptions}
              </select>
            </label>
          </div>
          <label>
            简介
            <textarea
              name="description"
              rows={3}
              maxLength={300}
              placeholder="说明资料用途和适用人群"
              defaultValue={base?.description}
            />
          </label>
          <label>
            封面
            <select name="cover" defaultValue={base?.cover || ''}>
              <option value="">使用模板封面</option>
              {types.map((k) => (
                <option key={k} value={k}>
                  {titles[k]}
                </option>
              ))}
            </select>
          </label>
          {create && (
            <>
              <label>
                标签
                <input name="tags" placeholder="多个标签用逗号分隔" />
              </label>
              <p>
                {type === 'PATIENT_SERVICE'
                  ? '创建后默认停用。要向患者开放问答，请在角色授权中允许患者阅读和问答，启用知识库并发布面向患者的文档。'
                  : '创建后默认停用。请先配置角色授权，再启用知识库。'}
              </p>
            </>
          )}
        </>
      ) : grants ? (
        <>
          <p>
            明确拒绝优先。未设置时仅继承本库适用的全院规则，无授权默认拒绝。下载和问答依赖阅读权限。
          </p>
          {!base?.departmentId && (
            <label>
              授权范围
              <select value={department} onChange={(e) => choose(e.target.value)}>
                <option value="">全院</option>
                {deptOptions}
              </select>
            </label>
          )}
          <div className="kb-policy">
            {Object.entries(grants.options)
              .filter(([r]) => !department || !['PATIENT', 'SUPER_ADMIN'].includes(r))
              .map(([r, choices]) => (
                <fieldset key={r}>
                  <legend>{roles[r]}</legend>
                  {r === 'PATIENT' && (
                    <p>
                      {['READ', 'ASK'].every((action) =>
                        rules.some(
                          (rule) =>
                            rule.subjectType === 'PATIENT' &&
                            rule.action === action &&
                            rule.effect === 'ALLOW',
                        ),
                      )
                        ? '授权保存且知识库启用后，患者可在智能问答中选择此库。'
                        : '患者智能问答需要同时将“阅读”和“问答”设为“允许”。'}
                    </p>
                  )}
                  <div className="kb-fields">
                    {choices.map((action) => {
                      const match = (x: Rule) =>
                        (x.roleCode ?? 'PATIENT') === r &&
                        x.action === action &&
                        x.departmentId === (department || null)
                      return (
                        <label key={action}>
                          {actions[action]}
                          <select
                            aria-label={`${roles[r]}${actions[action]}`}
                            value={rules.find(match)?.effect ?? ''}
                            onChange={(e) => {
                              const effect = e.target.value
                              const next = rules.filter((x) => !match(x))
                              if (effect === 'ALLOW' || effect === 'DENY')
                                next.push({
                                  roleCode: r === 'PATIENT' ? null : r,
                                  subjectType: r === 'PATIENT' ? 'PATIENT' : 'STAFF',
                                  departmentId: department || null,
                                  action,
                                  effect,
                                })
                              change(next)
                            }}
                          >
                            <option value="">未设置</option>
                            <option value="ALLOW">允许</option>
                            <option value="DENY">拒绝</option>
                          </select>
                        </label>
                      )
                    })}
                  </div>
                </fieldset>
              ))}
          </div>
          <p>保存所有范围的设置。授权仍受角色权限限制，审核另需专业资格。</p>
        </>
      ) : status ? (
        <p>
          确认{base?.active ? '停用' : '启用'}「{base?.name}」？
          <br />
          {base?.active
            ? '所有读者将立即失去访问权限，搜索和问答不再使用此库。原有分类、资料和授权将保留。'
            : '启用后，获阅读授权的用户可在知识库首页找到此库。'}
        </p>
      ) : remove ? (
        <p>
          确认删除「{item?.name}」？
          {category ? '有下级分类时需先移动或删除子项。' : '删除标签只会解除对应关联。'}
        </p>
      ) : (
        <>
          <label>
            {category ? '分类' : '标签'}名称
            <input required name="name" maxLength={category ? 50 : 30} defaultValue={item?.name} />
          </label>
          {category && (
            <div className="kb-fields">
              <label>
                上级分类
                <select name="parentId" defaultValue={node?.parentId ?? ''}>
                  <option value="">顶级分类</option>
                  {tree(base!.categories)
                    .filter((n) => n.id !== itemId)
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {'　'.repeat(n.level) + n.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                排序
                <input
                  type="number"
                  name="sort"
                  min="0"
                  max="9999"
                  defaultValue={node?.sort ?? 0}
                  required
                />
              </label>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="kb-buttons">
        <button type="button" disabled={busy} onClick={close}>
          取消
        </button>
        <button className="kb-primary" disabled={busy}>
          {busy
            ? '正在保存…'
            : remove
              ? '确认删除'
              : status
                ? base?.active
                  ? '确认停用'
                  : '确认启用'
                : create
                  ? '创建知识库'
                  : '保存'}
        </button>
      </div>
    </form>
  )
}
