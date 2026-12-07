/**
 * 窗口遮挡检测：被完全盖住的窗口，没必要让里面的联邦应用继续跑后台任务。
 *
 * 桌面上的联邦窗不是 iframe，而是和宿共用一棵 React 树的远程组件：syn 的每秒
 * `useNow`、30s React Query 轮询、dtw 的 WebSocket 等，都会在同一个主线程里
 * 持续调度。浏览器只看 `document.visibilityState`，而桌面窗无论盖没盖住都算
 * visible——所以这些后台任务不会自己停。开得越多、主线程越忙。
 *
 * React 19 的 `<Activity mode="hidden">` 会销毁子树 effect、保留组件状态，
 * 正是这里要的开关。但 hidden 还会给子树加 `display:none !important`，所以
 * **只能用在真正看不见的窗口上**：
 *   · 最小化（Window.tsx 已有 `win.min` 分支）
 *   · 被另一扇更高的窗 **完全覆盖**（本模块）
 * 只被部分盖住的窗仍要正常刷新，用户看得到它露出来的部分。
 *
 * 判定只认「单个更高的窗完整包住本窗」。多扇窗拼起来刚好盖满的情况不去算：
 * 漏判只是少省一点 CPU，误判却会让用户眼前还在的窗口突然空白，代价不对等。
 *
 * 结果用模块级 store + `useSyncExternalStore` 发布：每扇窗只订阅自己那一位，
 * 遮挡翻转时只有真正变化的那扇窗重渲染，桌面/Dock/MenuBar 都不动。
 */
import { useSyncExternalStore } from 'react'
import type { WinState } from './state'

type Rect = { x: number; y: number; w: number; h: number }

/** 引用稳定：没变化时保持同一个 Set，useSyncExternalStore 才不会空转 */
let covered: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
let timer = 0

/** 拖拽 / 改大小期间 wins 每帧都在变，遮挡状态跟着翻会让联邦应用反复挂载 */
const SETTLE_MS = 120

/** 和 index.css 的 `.window.max` 保持一致：最大化走的是 CSS，state 里的 x/y/w/h 没变 */
function rectOf(w: WinState, vw: number, vh: number): Rect {
  if (w.max) return { x: 26, y: 34, w: Math.max(0, vw - 52), h: Math.max(0, vh - 128) }
  return { x: w.x, y: w.y, w: w.w, h: w.h }
}

function contains(outer: Rect, inner: Rect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.w >= inner.x + inner.w &&
    outer.y + outer.h >= inner.y + inner.h
  )
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
}

function compute(wins: WinState[]): void {
  const vw = window.innerWidth
  const vh = window.innerHeight
  // 退场动画里的窗不算遮挡者（它正在消失），也不算被遮挡者（马上就没了）
  const visible = wins.filter((w) => !w.min && !w.anim)
  const rects = new Map(visible.map((w) => [w.id, rectOf(w, vw, vh)]))
  const next = new Set<string>()
  for (const w of visible) {
    const r = rects.get(w.id)!
    const hidden = visible.some(
      (o) => o.id !== w.id && o.z > w.z && contains(rects.get(o.id)!, r),
    )
    if (hidden) next.add(w.id)
  }
  if (sameSet(covered, next)) return
  covered = next
  for (const fn of [...listeners]) fn()
}

/** wins 变化时调用；稳定一小段时间后再算，避免拖拽时反复开关 effect */
export function recomputeOcclusion(wins: WinState[]): void {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => compute(wins), SETTLE_MS)
}

/** 窗口和应用卸载时取消在途计算，避免往已不存在的树上发通知 */
export function cancelOcclusion(): void {
  window.clearTimeout(timer)
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function snapshot(id: string): boolean {
  return covered.has(id)
}

/** 每扇窗只订阅自己是否被盖住 */
export function useOccluded(id: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => snapshot(id),
    () => false,
  )
}
