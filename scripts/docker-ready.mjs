import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

// 命名管道创建后，后端仍可能处于启动中。以服务端返回的版本为准。
function probe(timeout) {
  return spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout,
  })
}

export async function waitForDocker({
  check = probe,
  now = Date.now,
  sleep = delay,
  log = console.log,
  timeout = 120000,
} = {}) {
  const deadline = now() + timeout
  let notified = false
  while (now() < deadline) {
    const result = check(Math.max(1, Math.min(8000, deadline - now())))
    const version = result.stdout?.trim()
    if (result.status === 0 && version && version !== '<no value>') {
      if (notified) log('Docker 引擎已就绪，继续部署。')
      return version
    }
    const detail = result.stderr || ''
    if (result.error?.code === 'ENOENT') throw new Error('未找到 Docker 命令，请检查安装路径。')
    if (/permission denied|access (?:is )?denied|拒绝访问|权限不足/i.test(detail))
      throw new Error('当前终端无权访问 Docker 引擎。请使用启动 Docker Desktop 的 Windows 账号打开 PowerShell，确认 docker version 显示服务端版本后再部署。')
    if (result.error?.code !== 'ETIMEDOUT' &&
      !/cannot find the file|cannot connect|failed to connect|connection refused|not running|starting|系统找不到指定的文件|连接被拒绝|bad gateway|service unavailable|internal server error|unexpected EOF/i.test(detail))
      throw new Error('无法获取 Docker 服务端版本，请运行 docker version 查看错误详情。')
    if (!notified) {
      log('Docker 引擎尚未就绪，请打开 Docker Desktop 并使用 Linux 容器。将自动等待最多 ' + Math.ceil(timeout / 1000) + ' 秒。')
      notified = true
    }
    const remaining = deadline - now()
    if (remaining > 0) await sleep(Math.min(3000, remaining))
  }
  throw new Error('等待 Docker 引擎超时。请检查 Docker Desktop 的 Linux 引擎和 docker context show，确认 docker version 能显示服务端版本后重试。')
}
