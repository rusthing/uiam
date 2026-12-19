/**
 * 关窗守卫：给窗口一次「先别关」的机会。
 *
 * 系统设置里有未保存的站点草稿，点红绿灯或 ⌘W 时不能一声不响地丢掉。守卫是
 * 模块级 Map 而不是 context：`closeWin` 在壳层的 useCallback 里，拿不到子组件
 * 的 props；按窗口 id 注册一个同步函数是最短的路，也避免把「脏状态」提升到
 * 全局 store 里让每个窗口都跟着重渲染。
 *
 * 守卫返回 `false` 即中止本次关闭，它自己负责弹确认框，确认后再调 `closeWin`。
 */
export type WindowCloseGuard = () => boolean

const guards = new Map<string, WindowCloseGuard>()

export function setWindowCloseGuard(id: string, guard: WindowCloseGuard): void {
  guards.set(id, guard)
}

/** 只清除自己注册的那个守卫，避免旧窗口的清理函数误删新窗口的 */
export function clearWindowCloseGuard(id: string, guard?: WindowCloseGuard): void {
  if (!guard || guards.get(id) === guard) guards.delete(id)
}

export function allowWindowClose(id: string): boolean {
  const guard = guards.get(id)
  if (!guard) return true
  try {
    return guard() !== false
  } catch {
    // 守卫自己炸了不该把窗口卡死
    return true
  }
}
