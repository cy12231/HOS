import { useContext, useState, type ReactNode } from 'react'
import { passwordError, validPassword } from '../../../../packages/contracts/password.cjs'
import * as Dialog from '@radix-ui/react-dialog'
import { ChevronLeft, ChevronRight, Inbox, Search, X, type LucideIcon } from 'lucide-react'
import { Context, type User } from './model'

export function Avatar({ user }: { user: User }) {
  if (user.photo < 0) return <span className="portrait initials">{user.name.slice(-2)}</span>
  return (
    <span
      className="portrait"
      aria-hidden
      style={{
        backgroundPosition: (user.photo % 3) * 50 + '% ' + Math.floor(user.photo / 3) * 50 + '%',
      }}
    />
  )
}

export function Person({ user }: { user: User }) {
  return (
    <span className="person">
      <Avatar user={user} />
      {user.name}
    </span>
  )
}
export function Badge({ value }: { value: string }) {
  return (
    <span className="badge" data-label={value}>
      {value}
    </span>
  )
}
export function Title({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="title">
      <h1>{children}</h1>
      {action}
    </div>
  )
}
export function Modal({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="veil" />
        <Dialog.Content className="modal" aria-describedby={undefined}>
          <div className="row between">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="icon" aria-label="关闭">
              <X />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

type Option = string | { label: string; value: string }
export function Options({ values }: { values: Option[] }) {
  return values.map((item) =>
    typeof item === 'string' ? (
      <option key={item}>{item}</option>
    ) : (
      <option key={item.value} value={item.value}>
        {item.label}
      </option>
    ),
  )
}
export type Field = {
  name: string
  label?: string
  value?: string
  options?: Option[]
  multiple?: string[]
  optional?: boolean
  type?: 'date' | 'time' | 'datetime-local' | 'number' | 'textarea' | 'tel' | 'password'
  placeholder?: string
  readOnly?: boolean
}
export function Editor({
  title,
  description,
  fields,
  submit,
  close,
  button = '保存',
  secondaryAction,
}: {
  title: string
  description?: string
  fields: Field[]
  submit: (form: Record<string, string>) => string | void | Promise<string | void>
  close: () => void
  button?: string
  secondaryAction?: ReactNode
}) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <Modal
      title={title}
      close={() => {
        if (!saving) close()
      }}
    >
      {description && <p className="summary">{description}</p>}
      <form
        className="editor"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault()
          const values = new FormData(e.currentTarget)
          const form: Record<string, string> = {}
          for (const f of fields) {
            const raw = f.multiple
              ? values.getAll(f.name).join(',')
              : String(values.get(f.name) ?? '')
            form[f.name] = f.type === 'password' ? raw : raw.trim()
            if (!f.optional && !form[f.name]) return setError('请填写或选择' + (f.label ?? f.name))
            if (f.type === 'password' && !validPassword(raw)) return setError(passwordError)
            if (f.type === 'number' && form[f.name] && Number(form[f.name]) <= 0)
              return setError((f.label ?? f.name) + '必须大于零')
          }
          if (saving) return
          setSaving(true)
          try {
            const problem = await submit(form)
            if (problem) setError(problem)
            else close()
          } catch (err) {
            setError(err instanceof Error ? err.message : '保存失败')
          } finally {
            setSaving(false)
          }
        }}
      >
        {fields.map((f) => (
          <label key={f.name}>
            {f.label ?? f.name}
            {f.options ? (
              <select multiple={!!f.multiple} defaultValue={f.multiple ?? f.value} name={f.name}>
                <Options values={f.options} />
              </select>
            ) : f.type === 'textarea' ? (
              <textarea
                name={f.name}
                defaultValue={f.value}
                placeholder={f.placeholder}
                rows={3}
                maxLength={800}
              />
            ) : (
              <input
                name={f.name}
                defaultValue={f.value}
                readOnly={f.readOnly}
                maxLength={f.type === 'password' ? undefined : 90}
                autoComplete={f.type === 'password' ? 'new-password' : undefined}
                placeholder={f.placeholder}
                type={f.type ?? 'text'}
                step="any"
              />
            )}
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <footer>
          {secondaryAction && (
            <div inert={saving} onClickCapture={() => setError('')}>
              {secondaryAction}
            </div>
          )}
          <button type="button" disabled={saving} className="secondary" onClick={close}>
            取消
          </button>
          <button disabled={saving} className="primary">
            {saving ? '保存中…' : button}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (s: string) => void
  placeholder: string
}) {
  return (
    <label className="search">
      <Search size={18} />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
export function Filter({
  value,
  set,
  items,
  label,
}: {
  value: string
  set: (s: string) => void
  items: Option[]
  label: string
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{label}</option>
      <Options values={items} />
    </select>
  )
}
export function Empty({ text = '暂无匹配记录' }: { text?: string }) {
  return (
    <div className="empty">
      <Inbox />
      {text}
    </div>
  )
}
export function Table({
  columns,
  rows,
  limit,
  selected,
  onPageChange,
  remote,
}: {
  columns: string[]
  rows: { id: string; cells: ReactNode[] }[]
  limit?: number
  selected?: string
  onPageChange?: (id: string) => void
  remote?: { page: number; total: number; turn: (page: number) => void }
}) {
  const workspace = useContext(Context)
  const size = limit ?? Number(workspace?.data.settings.每页条数 ?? 6)
  const [index, setIndex] = useState(0)
  const count = remote?.total ?? rows.length
  const total = Math.max(1, Math.ceil(count / size))
  const current = remote ? remote.page - 1 : Math.min(index, total - 1)
  function turnPage(next: number) {
    if (remote) return remote.turn(next + 1)
    setIndex(next)
    const first = rows[next * size]
    if (first) onPageChange?.(first.id)
  }
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(remote ? rows : rows.slice(current * size, (current + 1) * size)).map((row) => (
              <tr key={row.id} className={selected === row.id ? 'chosen' : ''}>
                {row.cells.map((cell, i) => (
                  <td key={columns[i]}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length ? (
        <Empty />
      ) : rows.length > size || !limit ? (
        <div className="pager">
          <span>共 {count} 条</span>
          <div className="row">
            <button disabled={!current} aria-label="上一页" onClick={() => turnPage(current - 1)}>
              <ChevronLeft />
            </button>
            <span>
              {current + 1} / {total}
            </span>
            <button
              disabled={current === total - 1}
              aria-label="下一页"
              onClick={() => turnPage(current + 1)}
            >
              <ChevronRight />
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}
export function Metrics({ items }: { items: [string, number, LucideIcon, string][] }) {
  return (
    <section className="metrics">
      {items.map(([name, n, Icon, tone]) => (
        <div key={name} className={'panel metric ' + tone}>
          <span>
            <Icon strokeWidth={1.8} />
          </span>
          <div>
            {name}
            <strong>{n}</strong>
          </div>
        </div>
      ))}
    </section>
  )
}
