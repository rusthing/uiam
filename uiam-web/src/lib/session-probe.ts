/**
 * 会话探针：问网关「我这条会话还剩多少秒」。
 *
 * ## 为什么不能自己算
 *
 * 会话是**滑动**的：`最后一次通过网关验签的请求 + 空闲时长`。宿主看不见子应用发的
 * 请求（联邦窗口、iframe 各发各的），所以任何本地倒计时都只是猜——猜早了会在用户
 * 正用着别的窗口时突兀锁屏，猜晚了就是「窗体里突然冒出登录页」。
 *
 * 唯一知道真值的只有 Redis 里那个键的 `TTL`。网关为此开了只读探针
 * `GET /__gatex/session`：验签 + `TTL`，**不** `EXPIRE`。这一点很关键——如果探针
 * 走了普通认证管线，每次探测都会续期一次，会话就永远不死，锁屏形同虚设。
 *
 * ## 为什么不做心跳
 *
 * 探针频率故意跟着 `TTL` 走（见 `session-lock.ts`），而不是固定 60s 轮询：
 * 轮询次数多少其实无所谓（只读），但太密只会增加无意义的网关流量。
 */
import { AUTH_REQUIRED } from './auth-core'

/**
 * 探针路径。默认同源——生产里浏览器访问的就是网关，`/__gatex/session` 由
 * `request_filter` 在路由匹配之前短路；开发态 `AUTH_MODE=disabled`，整个模块不启用，
 * 不需要给 vite 加反代。
 */
export const PROBE_PATH = `${(import.meta.env.VITE_GATEX_BASE ?? '').replace(/\/+$/, '')}/__gatex/session`

export interface SessionProbe {
  /** 剩余秒数：正数=还剩多少秒，`0`=已失效，`-1`=键在但无 TTL，`-2`=键不存在 */
  ttl: number
  /** `false` 表示网关没做活跃度检查，`ttl` 不可信，调用方不要据此锁屏 */
  authoritative: boolean
  /** 网关的空闲时长（秒），用于给本地倒计时封顶 */
  idleSecs: number
  /** 令牌绝对到期时刻（Unix 秒），0 表示未知 */
  exp: number
}

/** 探针不可用（网络断开、网关 5xx、响应畸形）：当成「这一轮不知道」，不要锁屏 */
export class ProbeUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProbeUnavailableError'
  }
}

/** 探针是否启用（免登录构建里没有会话，也就没有可锁的东西） */
export function probeEnabled(): boolean {
  return AUTH_REQUIRED
}

/**
 * 读一次会话剩余寿命。
 *
 * - `401`：令牌已失效/被登出，返回 `ttl: 0`，由调用方锁屏
 * - 其它非 2xx、网络错误、响应不是 `{result:1}`：抛 {@link ProbeUnavailableError}
 *
 * `credentials: 'include'` 是必须的：Web 端的令牌在 adm 下发的 HttpOnly Cookie 里，
 * 不带凭据就永远是 401，会把所有人误锁。
 */
export async function fetchSessionProbe(signal?: AbortSignal): Promise<SessionProbe> {
  let response: Response
  try {
    response = await fetch(PROBE_PATH, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal,
    })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    throw new ProbeUnavailableError(`会话探针请求失败：${(error as Error).message}`)
  }

  if (response.status === 401) {
    // 网关明确说「这个令牌不作数」，不用再打 /auth/me 复核
    return { ttl: 0, authoritative: true, idleSecs: 0, exp: 0 }
  }
  if (!response.ok) {
    throw new ProbeUnavailableError(`会话探针返回 HTTP ${response.status}`)
  }

  let payload: {
    result?: number
    ttl?: number
    authoritative?: boolean
    idleSecs?: number
    exp?: number
  }
  try {
    payload = (await response.json()) as typeof payload
  } catch {
    throw new ProbeUnavailableError('会话探针响应不是 JSON')
  }
  if (payload.result !== 1 || typeof payload.ttl !== 'number') {
    throw new ProbeUnavailableError('会话探针响应缺少 ttl')
  }
  const idleSecs = Number(payload.idleSecs)
  const exp = Number(payload.exp)
  return {
    ttl: payload.ttl,
    authoritative: payload.authoritative !== false,
    idleSecs: Number.isFinite(idleSecs) && idleSecs > 0 ? idleSecs : 1800,
    exp: Number.isFinite(exp) ? exp : 0,
  }
}
