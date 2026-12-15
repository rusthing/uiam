export const SESSION_EXPIRED_EVENT = 'rusthing:session-expired'

interface SessionExpiredDetail {
  source?: string
  status?: number
  code?: string
  path?: string
}

/**
 * 接收同页联邦应用广播的统一失效事件，并交给宿主做 TTL 复核。
 *
 * 子应用的一次 401 也可能只是自身路由策略或上游凭证问题，因此这里绝不直接锁屏；
 * 同一轮在途复核和 1 秒内的重复信号合并，避免多个窗口同时打满会话探针。
 */
export function installSessionExpiredBridge(options: {
  target?: EventTarget
  verify: (reason: string) => Promise<void>
  now?: () => number
  cooldownMs?: number
}): () => void {
  const target = options.target ?? globalThis
  const now = options.now ?? Date.now
  const cooldownMs = options.cooldownMs ?? 1_000
  let lastVerifyAt = Number.NEGATIVE_INFINITY
  let inflight = false

  const onExpired = (event: Event) => {
    const timestamp = now()
    if (inflight || timestamp - lastVerifyAt < cooldownMs) return
    lastVerifyAt = timestamp
    inflight = true
    const detail = (event as CustomEvent<SessionExpiredDetail>).detail
    const source = detail?.source ?? detail?.path ?? detail?.code ?? 'federation'
    void Promise.resolve()
      .then(() => options.verify(`应用报告会话失效：${String(source).slice(0, 160)}`))
      .catch(() => undefined)
      .finally(() => { inflight = false })
  }

  target.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
  return () => target.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
}
