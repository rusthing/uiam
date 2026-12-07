/**
 * 锁屏的唯一出口。
 *
 * 所有「会话没了」的信号都收敛到 {@link lockSession}：探针发现 `ttl<=0`、接口 401
 * 复核通过、子应用经桥接报告失效。调用它之后只做一件事——把会话清掉并广播，
 * `AuthGate` 随即卸载整个桌面（含所有联邦窗口与 iframe），露出仿 macOS 的锁屏。
 *
 * ## 为什么必须在宿主层锁，而不是让各窗口自己弹登录页
 *
 * 窗口里的应用只知道自己那次请求被拒了，它会把登录页画在**自己的窗体内**：用户
 * 看到的是某个窗口突然变成登录表单，其他窗口还是旧数据，点谁谁弹。会话是宿主的
 * 一份状态，失效也该在宿主这一层一次性处理：整块桌面下线，锁屏出现。
 *
 * ## 为什么不用 BroadcastChannel
 *
 * `clearSession()` 删的是同源 `localStorage`，浏览器天然会给其他标签页发 `storage`
 * 事件，`AuthProvider` 已经在监听——删一个键就把所有标签页一起锁了，比自建广播
 * 通道更可靠（也覆盖了「另一个标签页根本没开探针」的情况）。
 */
import { handleUnauthorized } from './auth-core'
import { fetchSessionProbe } from './session-probe'

/** 同一次失效往往有多个信号同时到达（探针 + 若干在途请求的 401），只处理第一个 */
const LOCK_DEBOUNCE_MS = 1_000
let lastLockedAt = 0

/**
 * 锁定桌面：清会话 + 通知界面回锁屏。幂等。
 *
 * 注意**不清理窗口快照**：解锁后要按同一 userId 恢复上次的窗口布局，
 * 那是 `shell/state` 的事，锁屏不该顺手把用户的桌面弄丢。
 */
export function lockSession(reason: string): void {
  const now = Date.now()
  if (now - lastLockedAt < LOCK_DEBOUNCE_MS) return
  lastLockedAt = now
  // 只在控制台留痕：锁屏是正常行为，不该在用户界面上弹错误提示
  console.warn(`[session] 锁定桌面：${reason}`)
  handleUnauthorized()
}

/**
 * 先向网关复核，确认会话真的没了才锁。
 *
 * 给「别人说有 401」的场景用（子应用通过桥接报告失效、接口返回 401 但不确定是
 * 会话还是路由策略）。Redis 的 `TTL` 是唯一真值，探不到（网络/网关故障）就**不锁**——
 * 宁可晚一秒，也不能把正在干活的用户踢出去。
 */
export async function verifyAndLock(reason: string): Promise<void> {
  try {
    const probe = await fetchSessionProbe()
    if (probe.authoritative && probe.ttl <= 0) lockSession(reason)
  } catch {
    /* 探针不可用：证据不足，交给定时探针下一轮再判 */
  }
}
