// 只在镜像不可用时换源。容器报错、端口冲突和存储桶初始化失败分别处理。
export function startOptionalServices(run, strict, env = { ...process.env }, warn = console.warn) {
  const failed = []
  const compose = (...args) => run('docker', ['compose', ...args], { env }).status === 0
  const pull = (service) => compose('pull', '--policy', 'missing', service)

  function prepare(service) {
    const [key, fallback] = {
      redis: ['HOS_REDIS_IMAGE', 'redis:7-alpine'],
      minio: ['HOS_MINIO_REPOSITORY', 'docker.io/jcometki/minio'],
      'bucket-init': ['HOS_MC_REPOSITORY', 'docker.io/apecloud/mc'],
    }[service]
    if (
      service === 'redis' &&
      !env[key] &&
      run('docker', ['image', 'inspect', fallback], { stdio: 'ignore' }).status === 0
    ) {
      env[key] = fallback
    }
    if (pull(service)) return true
    if (!env[key]) {
      // MinIO 的摘要保留在 compose.yaml 中。切换仓库不改变允许下载的内容。
      warn(service + ' 默认镜像拉取失败，正在尝试 ' + fallback)
      env[key] = fallback
      if (pull(service)) return true
    }
    warn(
      service + ' 镜像拉取失败，请检查上方仓库错误。单独重试命令为 docker compose pull ' + service,
    )
    return false
  }

  for (const service of ['redis', 'minio']) {
    if (!prepare(service)) {
      failed.push(service)
      continue
    }
    if (!compose('up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '120', service)) {
      warn(
        service +
          ' 镜像已就绪，但容器启动或健康检查失败。请运行 docker compose logs --tail 50 ' +
          service,
      )
      failed.push(service)
    } else if (service === 'minio') {
      if (!prepare('bucket-init')) {
        failed.push('bucket-init')
      } else if (!compose('run', '--rm', '--no-deps', '--pull', 'never', 'bucket-init')) {
        warn('MinIO 已启动，但存储桶初始化失败，请检查上方客户端输出。')
        failed.push('bucket-init')
      }
    }
  }
  if (failed.length) {
    const message = '未完成的依赖步骤：' + failed.join('、')
    if (strict) throw new Error(message)
    warn(message + '。PostgreSQL 已通过验证，继续启动前后端。')
  }
}
