import { fork } from 'node:child_process'
import { watch } from 'node:fs'
import { setTimeout, clearTimeout } from 'node:timers'
import { fileURLToPath } from 'node:url'

// 开发环境只监听源码。普通的 node --watch 在服务异常退出后会等待下次文件修改。
const cwd = fileURLToPath(new URL('../apps/api/', import.meta.url))
let child, restartTimer, editTimer
let stopping = false,
  updating = false
let failures = []

function launch() {
  if (stopping || child) return
  const worker = fork('src/main.ts', [], {
    cwd,
    execArgv: ['--env-file=../../.env', '--import', 'tsx'],
    windowsHide: true,
  })
  child = worker
  worker.once('error', (error) => {
    console.error('无法启动后端进程。', error.message)
    stop(1)
  })
  worker.once('exit', (code, signal) => {
    child = undefined
    if (stopping) return
    if (updating) {
      updating = false
      launch()
      return
    }
    if (signal === 'SIGINT' || signal === 'SIGTERM') return stop(0)
    const now = Date.now()
    failures = failures.filter((at) => now - at < 60000)
    console.error('后端服务意外退出，退出码为', code ?? signal)
    if (failures.length >= 2) {
      console.error('后端在一分钟内连续退出，已停止重启。请检查上方报错并运行 npm run doctor。')
      return stop(1)
    }
    failures.push(now)
    console.warn('正在重新启动后端服务，第 ' + failures.length + ' 次重试。')
    restartTimer = setTimeout(launch, 400 * failures.length)
  })
}

function restart() {
  clearTimeout(editTimer)
  editTimer = setTimeout(() => {
    if (stopping || updating) return
    clearTimeout(restartTimer)
    failures = []
    if (!child) return launch()
    updating = true
    child.kill()
  }, 250)
}
const watchers = ['../apps/api/src/', '../packages/contracts/'].map((dir) =>
  watch(new URL(dir, import.meta.url), { recursive: true }, (_, name) => {
    if (!name || /\.(?:ts|cjs|mjs|js)$/.test(name)) restart()
  }),
)
function stop(code) {
  stopping = true
  clearTimeout(restartTimer)
  clearTimeout(editTimer)
  for (const watcher of watchers) watcher.close()
  if (child?.pid && child.exitCode === null) child.kill()
  process.exitCode = code
}

process.on('SIGINT', () => stop(130))
process.on('SIGTERM', () => stop(143))
launch()
