/**
 * 桌面锁屏守卫：在会话真正过期**之前**把桌面锁住。
 *
 * ## 和其它方案的差别
 *
 * - **不轮询「用户有没有动作」**。宿主看不见联邦窗口、iframe 发的请求，任何基于
 *   宿主自身活动的心跳都会误判；而且固定间隔的探活如果走的是普通认证管线，会
 *   顺手把会话续期，做成「永远不锁的自动锁屏」。
 * - **跟着 Redis 的 `TTL` 走**。会话是滑动的，`最后一次过网关的请求 + 空闲时长`
 *   才是截止时刻，只有 Redis 知道。每次探到 `ttl` 就把它当成下一次闹钟的间隔，
 *   到点再问一次；问到的 `ttl` 已经小于 1 就锁屏。只要用户还在任何窗口里操作，
 *   `ttl` 每次都会被别的请求推回去，闹钟自然后延，不会锁到正在干活的人。
 * - **探测失败不锁屏**。网关重启、网络抖动、Redis 短故障都会让探针 503，
 *   这类不确定只退避 60 秒重试。
 *
 * 打断点：页面重新可见（`visibilitychange`）、`pageshow`、窗口重新获得焦点、
 * 恢复联网时立刻补一次，因为挂在后台的定时器会被浏览器合并/延迟，而那时候
 * 会话早就在没人看的情况下过期了。
 */
import { useEffect } from 'react'
import { useAuth } from './auth-context'
import { probeEnabled, fetchSessionProbe, ProbeUnavailableError } from './session-probe'
import { lockSession } from './session-lock'

/** 最短间隔：`ttl` 只剩几秒时不必空转，5 秒后再问一次即可 */
const MIN_DELAY_MS = 5_000
/** 最长间隔：空闲 30 分钟，30 秒一问最多也只多 30 次只读 TTL，成本可忽略 */
const MAX_DELAY_MS = 30_000
/** 探针不可用时的退避 */
const RETRY_MS = 60_000

export function SessionLockWatcher() {
  const { session } = useAuth()
  const userId = session?.userId

  useEffect(() => {
    if (!probeEnabled() || userId === undefined || userId === null) return

    let stopped = false
    let timer = 0
    let inflight: AbortController | null = null

    const schedule = (delayMs: number) => {
      window.clearTimeout(timer)
      if (stopped) return
      timer = window.setTimeout(() => void tick(), delayMs)
    }

    const tick = async () => {
      inflight?.abort()
      const controller = new AbortController()
      inflight = controller

      let ttl: number
      let exp: number
      try {
        const probe = await fetchSessionProbe(controller.signal)
        if (stopped) return
        // 网关没做活跃度检查：`ttl` 没有意义，别据此锁屏
        if (!probe.authoritative) {
          schedule(RETRY_MS)
          return
        }
        ttl = probe.ttl
        exp = probe.exp
      } catch (error) {
        if (stopped || (error as Error)?.name === 'AbortError') return
        if (error instanceof ProbeUnavailableError) {
          schedule(RETRY_MS)
          return
        }
        throw error
      }

      // -2 = 键不存在（已过期或已登出），-1 = 键在但没 TTL（异常），都按失效处理
      if (ttl <= 0) {
        lockSession(`网关会话 TTL=${ttl}`)
        return
      }

      // 两个截止条件都要排进闹钟：滑动空闲（ttl）与令牌绝对上限（exp）。
      // 只看 ttl 的话，连着干满 12 小时的人会在下一次请求时才被踢出去。
      const idleDelay = Math.max(ttl - 1, 0) * 1000
      const absoluteDelay = exp > 0 ? exp * 1000 - Date.now() : Number.POSITIVE_INFINITY
      if (absoluteDelay <= 0) {
        lockSession(`令牌到达绝对上限（exp=${exp}）`)
        return
      }
      const delay = Math.min(idleDelay, absoluteDelay, MAX_DELAY_MS)
      schedule(Math.max(delay, MIN_DELAY_MS))
    }

    const wake = () => {
      if (stopped) return
      if (document.visibilityState === 'hidden') return
      void tick()
    }

    void tick()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('pageshow', wake)
    window.addEventListener('focus', wake)
    window.addEventListener('online', wake)

    return () => {
      stopped = true
      window.clearTimeout(timer)
      inflight?.abort()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('focus', wake)
      window.removeEventListener('online', wake)
    }
  }, [userId])

  return null
}
