import { spawn, spawnSync } from 'node:child_process'

// npm 按顺序运行工作区脚本。两个常驻服务需要并行启动，并在退出时一起停止。
const windows = process.platform === 'win32'
const services = new Set()
let stopping = false

function stop(exitCode) {
  if (stopping) return
  stopping = true
  process.exitCode = exitCode
  for (const child of services) {
    if (!child.pid || child.exitCode !== null) continue
    if (windows) {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  }
}

for (const workspace of ['@hos/api', '@hos/web']) {
  const child = spawn(
    process.execPath,
    [
      process.env.npm_execpath,
      'run',
      process.env.npm_lifecycle_event === 'start' ? 'start' : 'dev',
      '--workspace',
      workspace,
    ],
    { stdio: 'inherit', detached: !windows },
  )
  services.add(child)
  child.once('error', (error) => {
    console.error(workspace, error.message)
    stop(1)
  })
  child.once('exit', (code) => {
    services.delete(child)
    stop(code ?? 1)
  })
}

if (process.env.NODE_ENV !== 'production') process.env.KNOWLEDGE_ENABLED ??= '1'
if (process.env.KNOWLEDGE_ENABLED === '1' && process.env.HOS_LOCAL_DEMO !== '1') {
  const worker = spawn(process.execPath, [process.env.npm_execpath, 'run', 'knowledge:worker'], {
    stdio: 'inherit',
    detached: !windows,
  })
  services.add(worker)
  worker.once('error', () => console.error('无法启动知识库后台任务'))
  worker.once('exit', () => {
    services.delete(worker)
    if (!stopping) console.warn('知识库后台任务已停止，其他服务继续运行。')
  })
}

process.on('SIGINT', () => stop(130))
process.on('SIGTERM', () => stop(143))
