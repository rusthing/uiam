/**
 * 每扇窗的细粒度快照：焦点切换 / 拖拽 / 关窗只让**受影响的那扇窗**重渲染。
 *
 * 桌面原来把整个 `wins` 数组连同 titles/paths 一起塞进 ShellContext，
 * 任何一次 `setWins` 都会让 `Desktop` 重建数组、每扇 WindowFrame 拿到全新的
 * `win` 对象，连内容区周围的组件树都跟着重渲一遍。开三扇窗切换 30 次焦点，
 * 实测有 270 次内容区 DOM 变更——联邦窗越多，这个连锁越贵。
 *
 * 这里把「一扇窗需要知道的东西」拆成独立订阅：WindowFrame 按 id 订阅自己的
 * 几何 / 焦点 / 标题 / 路径。焦点切换只换两扇窗的 focused，拖拽只动一扇窗的
 * 几何，其余窗口的快照引用不变，`useSyncExternalStore` 直接跳过。
 *
 * 几何对象只在真正变化时才换新引用（见 equalGeo）：拖动/resize 松手提交时
 * 即便坐标没变也不发通知。
 */
import { useSyncExternalStore } from 'react'
import type { WinState } from './state'

export interface WindowView {
  win: WinState
  focused: boolean
  title?: string
  path?: string
}

/** 快照按 id 存，没变化时保持同一引用 */
const views = new Map<string, WindowView>()
const listeners = new Map<string, Set<() => void>>()
const EMPTY: Set<() => void> = new Set()

function publish(id: string, view: WindowView): void {
  views.set(id, view)
  for (const fn of [...(listeners.get(id) ?? EMPTY)]) fn()
}

function sameGeo(a: WinState, b: WinState): boolean {
  return (
    a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h &&
    a.min === b.min && a.max === b.max && a.z === b.z &&
    a.anim === b.anim
  )
}

/**
 * ShellProvider 在每次 setWins / 焦点 / 标题 / 路径变化后调用。
 * 逐项比较，只有真正变化的那扇窗才发通知。
 */
export function publishWindows(
  wins: WinState[],
  focusId: string | null,
  titles: Record<string, string>,
  paths: Record<string, string>,
): void {
  for (const w of wins) {
    const prev = views.get(w.id)
    const focused = focusId === w.id
    const title = titles[w.id]
    const path = paths[w.id]
    if (
      prev &&
      sameGeo(prev.win, w) &&
      prev.focused === focused &&
      prev.title === title &&
      prev.path === path
    ) {
      continue
    }
    publish(w.id, { win: w, focused, title, path })
  }
  // 关掉的窗：快照清掉，避免下次开同名应用拿到旧几何
  const open = new Set(wins.map((w) => w.id))
  for (const id of views.keys()) {
    if (!open.has(id)) {
      views.delete(id)
      for (const fn of [...(listeners.get(id) ?? EMPTY)]) fn()
    }
  }
  publishIds(wins.map((w) => w.id))
}

function subscribe(id: string, fn: () => void): () => void {
  let set = listeners.get(id)
  if (!set) {
    set = new Set()
    listeners.set(id, set)
  }
  set.add(fn)
  return () => {
    const cur = listeners.get(id)
    cur?.delete(fn)
    if (cur?.size === 0) listeners.delete(id)
  }
}

/** 每扇窗只订阅自己的那一份；返回的对象在没变化时引用稳定 */
export function useWindowView(id: string): WindowView | undefined {
  const sub = (fn: () => void) => subscribe(id, fn)
  const get = () => views.get(id)
  return useSyncExternalStore(sub, get, get)
}

/**
 * 「开了哪些窗」的稳定数组。
 *
 * 只要成员没变，顺序也保持上一次的样子——`wins` 是按 z 序排的，聚焦会把某扇窗
 * 顶到最前，如果照着 z 序发布，光切焦点就会让订阅者重渲染。列表型 UI（设置面板里
 * 的「聚焦 XX / 全部关闭」）要的是成员，不是层级，冻结顺序反而不会乱跳。
 */
let idsSnapshot: string[] = []
const idsListeners = new Set<() => void>()

function publishIds(next: string[]): void {
  const alive = new Set(next)
  const kept = idsSnapshot.filter((id) => alive.has(id))
  const keptSet = new Set(kept)
  for (const id of next) if (!keptSet.has(id)) kept.push(id)
  const unchanged =
    kept.length === idsSnapshot.length && kept.every((id, i) => id === idsSnapshot[i])
  if (unchanged) return
  idsSnapshot = kept
  for (const fn of [...idsListeners]) fn()
}

export function useWindowIds(): string[] {
  const sub = (fn: () => void) => {
    idsListeners.add(fn)
    return () => {
      idsListeners.delete(fn)
    }
  }
  const get = () => idsSnapshot
  return useSyncExternalStore(sub, get, get)
}
