import { useState } from 'react'
import { ArrowRightLeft, CalendarDays } from 'lucide-react'
import { useQuery } from './api'
import { useHospital, type User } from './model'
import { Modal } from './ui'

type TaskGroup = {
  kind: 'visit' | 'care'
  items: { key: string; time: string }[]
  candidates: { login: string; name: string; blocked: string[] }[]
}
type DepartmentWork = {
  dept: string
  name: string
  active: boolean
  seen: number
  completed: number
  shifts: number
  tasks: TaskGroup[]
}
type Work = { version: number; groups: DepartmentWork[] }
const label = (group: TaskGroup) => (group.kind === 'visit' ? '候诊' : '未完成护理')

function Handoff({
  user,
  dept,
  task,
  version,
  back,
}: {
  user: User
  dept: DepartmentWork
  task: TaskGroup
  version: number
  back: () => void
}) {
  const { save } = useHospital()
  const all = task.items.map((item) => item.key)
  const [keys, setKeys] = useState(all)
  const [login, setLogin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const role = task.kind === 'visit' ? '医生' : '护士'
  const choices = task.candidates.filter((u) => !u.blocked.some((k) => keys.includes(k)))
  const recipient = choices.find((u) => u.login === login)
  async function submit() {
    if (!recipient || !keys.length || busy) return
    setBusy(true)
    setError('')
    try {
      await save(
        '/users/' + user.id + '/assignments/' + encodeURIComponent(dept.dept) + '/transfer',
        'POST',
        { keys, recipient: recipient.login, kind: task.kind, expectedVersion: version },
        keys.length + ' 条' + label(task) + '已转交给' + recipient.name,
      )
      back()
    } catch (e) {
      setError(e instanceof Error ? e.message : '转交失败，请刷新后重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={'转交' + label(task)}
      close={() => {
        if (!busy) back()
      }}
    >
      <p>
        <strong>
          {dept.name} · {user.name}（{user.id}）
        </strong>
      </p>
      <fieldset disabled={busy} className="handoff">
        <div className="row between">
          <strong>
            按就诊时间选择（已选 {keys.length} / {all.length}）
          </strong>
          <button className="link" onClick={() => setKeys(keys.length === all.length ? [] : all)}>
            {keys.length === all.length ? '取消全选' : '全选'}
          </button>
        </div>
        <div className="handoff-items">
          {task.items.map((item, i) => (
            <label key={item.key}>
              <input
                type="checkbox"
                checked={keys.includes(item.key)}
                onChange={(e) =>
                  setKeys(
                    e.target.checked ? [...keys, item.key] : keys.filter((k) => k !== item.key),
                  )
                }
              />
              {item.time} · {label(task)} #{i + 1}
            </label>
          ))}
        </div>
        <label>
          接收{role}
          <select value={recipient?.login ?? ''} onChange={(e) => setLogin(e.target.value)}>
            <option value="">请选择本科室的{role}</option>
            {choices.map((u) => (
              <option key={u.login} value={u.login}>
                {u.name}（{u.login}）
              </option>
            ))}
          </select>
        </label>
        {!task.candidates.length ? (
          <p role="alert">
            暂无其他在岗{role}。请先在用户管理中为接收人分配该科室，并确认其任职有效。
          </p>
        ) : !choices.length ? (
          <p role="alert">其他护士已有相关分工，请分批选择或安排其他护士接收。</p>
        ) : null}
        {recipient && keys.length > 0 && (
          <p className="summary">
            确认将{user.name}的 {keys.length} 条{label(task)}转交给{recipient.name}（
            {recipient.login}）？确认后立即生效。
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button className="secondary" onClick={back}>
            返回分工
          </button>
          <button
            className="primary"
            disabled={!recipient || !keys.length || busy}
            onClick={submit}
          >
            {busy ? '转交中…' : '确认转交'}
          </button>
        </footer>
      </fieldset>
    </Modal>
  )
}

export function Assignments({
  user,
  close,
  edit,
  inEditor,
}: {
  user: User
  close: () => void
  edit: () => void
  inEditor: boolean
}) {
  const { allowed, go } = useHospital()
  const [target, setTarget] = useState<{ dept: DepartmentWork; task: TaskGroup; version: number }>()
  const [revision, refresh] = useState(0)
  const { value, error } = useQuery<Work>('/users/' + user.id + '/assignments', revision)
  const pending =
    value?.groups.reduce(
      (n, d) => n + d.tasks.reduce((count, g) => count + g.items.length, 0),
      0,
    ) ?? 0
  const shifts = value?.groups.reduce((n, d) => n + d.shifts, 0) ?? 0
  function reset() {
    setTarget(undefined)
    refresh((n) => n + 1)
  }
  if (target) return <Handoff user={user} {...target} back={reset} />
  return (
    <Modal title="就诊与护理分工" close={close}>
      <div className="row between">
        <strong>
          {user.name}（{user.id}） · {user.role}
        </strong>
        <button className="link" onClick={reset}>
          刷新
        </button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !value ? (
        <p>正在读取分工…</p>
      ) : (
        <>
          <p className="summary">
            {pending || shifts
              ? '换角色前还需处理 ' + pending + ' 条待办、' + shifts + ' 条今日及以后的排班。'
              : '没有待转交的分工或待调整的排班。'}
            已接诊和已完成的记录保留原归属。
          </p>
          {value.groups.map((d) => (
            <section className="assignment-group" key={d.dept}>
              <strong>
                {d.name}
                {!d.active ? '（已停用）' : ''}
              </strong>
              <div className="assignment-history">
                已接诊 {d.seen} 条 · 护理已完成 {d.completed} 条
              </div>
              {d.tasks.map((task) => (
                <div className="row between" key={task.kind}>
                  <span>
                    {label(task)} {task.items.length} 条
                  </span>
                  <button
                    className="link"
                    disabled={!d.active}
                    onClick={() => setTarget({ dept: d, task, version: value.version })}
                  >
                    <ArrowRightLeft size={16} />
                    转交{task.kind === 'visit' ? '候诊' : '护理'}
                  </button>
                </div>
              ))}
              {!!d.shifts && (
                <div className="row between">
                  <span>今日及以后排班 {d.shifts} 条</span>
                  {allowed('科室排班') && (
                    <button
                      className="link"
                      onClick={() => go('科室排班/' + d.dept + '/' + user.id)}
                    >
                      <CalendarDays size={16} />
                      调整排班
                    </button>
                  )}
                </div>
              )}
              {!d.active && !!d.tasks.length && (
                <p role="alert">请先在科室管理中启用该科室，再转交待办。</p>
              )}
            </section>
          ))}
          {inEditor && !!shifts && allowed('科室排班') && (
            <p className="assignment-history">前往排班页将离开编辑页面，未保存的修改会丢失。</p>
          )}
        </>
      )}
      <footer>
        {!inEditor && (
          <button className="secondary" onClick={close}>
            关闭
          </button>
        )}
        <button className="primary" onClick={edit}>
          {inEditor ? '返回编辑' : '编辑用户'}
        </button>
      </footer>
    </Modal>
  )
}
