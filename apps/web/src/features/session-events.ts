type SessionEvent = 'login' | 'logout' | 'changed'

// 只广播会话变化，账号信息和权限仍由各标签页向服务端读取。
export function sessionEvents(name: 'hos.session' | 'hos-patient', refresh: () => void) {
  try {
    const channel = new BroadcastChannel(name)
    channel.onmessage = refresh
    return {
      postMessage: (event: SessionEvent) => channel.postMessage(event),
      close: () => channel.close(),
    }
  } catch {
    // 部分浏览器或隐私设置会禁用 BroadcastChannel。
    const key = name + '.event'
    const receive = (event: StorageEvent) => {
      if (event.key === key && event.newValue) refresh()
    }
    window.addEventListener('storage', receive)
    return {
      postMessage(event: SessionEvent) {
        try {
          window.localStorage.setItem(key, event)
          window.localStorage.removeItem(key)
        } catch {
          // 禁用本地存储时，当前标签页仍能正常登录和退出。
        }
      },
      close: () => window.removeEventListener('storage', receive),
    }
  }
}
