/**
 * 窗口级前进 / 后退：标题栏右上角两个按钮背后的路由历史。
 *
 * 外壳不认识任何子应用的路由器：联邦模块用的是 MemoryRouter，iframe 里是另一份
 * BrowserRouter，内置面板则根本没有路由。所以这里只记「应用回报过的路径」这一层
 * 事实，真正的跳转交给各适配器（联邦重挂到目标路由、iframe 走自己的 history）。
 *
 * 按 app.id 隔离，和刷新广播、titles/paths 同一口径——一个应用一扇窗。路径重复的
 * 回报（标题异步回来时 RouteReporter 会再报一次）不重复入栈；点击按钮造成的跳转
 * 先挪指针并记下 expected，应用随后回报同一路径时只消费、不把历史撑长。
 *
 * 入口那条记录先是「配置里的入口」，应用挂载后第一次回报才算确认（见 NavStack.confirmed）：
 * 应用普遍会把 `/` replace 到真正的默认页，这不算一次可后退的跳转。
 */
import { useCallback, useSyncExternalStore } from 'react'

export type NavDirection = 'back' | 'forward'
/** `goto` 是「直接跳到某个路径」，不是历史回溯：待办点一条任务就靠它落进处理页 */
export type NavDir = NavDirection | 'goto'

export interface NavSnapshot {
  canBack: boolean
  canForward: boolean
}

interface NavStack {
  entries: string[]
  index: number
  /** 程序化导航后预期应用会回报的路由；命中就消费掉，不再入栈 */
  expected?: string
  /**
   * 入口路径是否已经被应用确认过。开窗时写进去的是配置里的入口（多半是 `/`），
   * 应用挂载后常常 replace 重定向到真正的默认页（adm 的 `/` → 首个菜单），
   * 这种「同一页的换名」不该算一次可后退的跳转，否则窗口一打开后退就可点、
   * 点了却原地不动。第一次回报只校正入口，不入栈。
   */
  confirmed: boolean
}

type NavHandler = (dir: NavDir, path: string, seq: number) => void

const stacks = new Map<string, NavStack>()
/** useSyncExternalStore 要求快照在没变化时保持同一引用 */
const snapshots = new Map<string, NavSnapshot>()
const listeners = new Map<string, Set<() => void>>()
const commands = new Map<string, Set<NavHandler>>()
const EMPTY: NavSnapshot = { canBack: false, canForward: false }

/** 导航序号：联邦适配器用它做重挂 key，连点同一目标也能强制重新挂载 */
let seq = 0

function snapshotOf(appId: string): NavSnapshot {
  const stack = stacks.get(appId)
  if (!stack) return EMPTY
  return {
    canBack: stack.index > 0,
    canForward: stack.index < stack.entries.length - 1,
  }
}

function publish(appId: string): void {
  const next = snapshotOf(appId)
  const prev = snapshots.get(appId) ?? EMPTY
  if (prev.canBack === next.canBack && prev.canForward === next.canForward) return
  snapshots.set(appId, next)
  // 拷一份再遍历：订阅者可能在回调里退订
  for (const fn of [...(listeners.get(appId) ?? [])]) fn()
}

function stackFor(appId: string, initial?: string): NavStack {
  let stack = stacks.get(appId)
  if (!stack) {
    stack = { entries: [initial || '/'], index: 0, confirmed: false }
    stacks.set(appId, stack)
    publish(appId)
  }
  return stack
}

/** 开窗 / 刷新时重置为该应用的入口路由 */
export function resetNav(appId: string, initialPath: string): void {
  const entries = [initialPath || '/']
  const prev = stacks.get(appId)
  if (prev && prev.entries.length === 1 && prev.entries[0] === entries[0]) {
    prev.expected = undefined
    return
  }
  stacks.set(appId, { entries, index: 0, confirmed: false })
  publish(appId)
}

/** 关窗时丢掉历史，下次开窗不该退回上一次会话的页面 */
export function clearNav(appId: string): void {
  if (!stacks.delete(appId)) return
  snapshots.delete(appId)
  for (const fn of [...(listeners.get(appId) ?? [])]) fn()
}

/** 应用回报当前路由；重复回报不入栈 */
export function recordRoute(appId: string, path: string): void {
  if (!path) return
  const stack = stackFor(appId, path)
  // 开窗后的第一次回报只校正入口（应用 replace 到默认页），不当成一次跳转
  if (!stack.confirmed) {
    stack.confirmed = true
    stack.expected = undefined
    if (stack.entries.length === 1) {
      stack.entries[0] = path
      stack.index = 0
    }
    publish(appId)
    return
  }
  if (stack.expected !== undefined && stack.expected === path) {
    stack.expected = undefined
    return
  }
  stack.expected = undefined
  if (stack.entries[stack.index] === path) return
  // iframe 自己走 history 之后回报的正好是下一条：只挪指针，别把历史截断了
  if (stack.entries[stack.index + 1] === path) {
    stack.index += 1
    publish(appId)
    return
  }
  stack.entries = stack.entries.slice(0, stack.index + 1)
  stack.entries.push(path)
  stack.index = stack.entries.length - 1
  publish(appId)
}

/** 订阅按钮的可用状态 */
export function subscribeNav(appId: string, fn: () => void): () => void {
  let set = listeners.get(appId)
  if (!set) {
    set = new Set()
    listeners.set(appId, set)
  }
  set.add(fn)
  return () => {
    const cur = listeners.get(appId)
    if (!cur) return
    cur.delete(fn)
    if (cur.size === 0) listeners.delete(appId)
  }
}

export function getNavSnapshot(appId: string): NavSnapshot {
  return snapshots.get(appId) ?? EMPTY
}

/** 只订阅历史可用性，不跟着 shell 的几何 / 焦点状态重渲染 */
export function useNavSnapshot(appId: string): NavSnapshot {
  const subscribe = useCallback((fn: () => void) => subscribeNav(appId, fn), [appId])
  const get = useCallback(() => getNavSnapshot(appId), [appId])
  return useSyncExternalStore(subscribe, get, get)
}

/** 适配器注册「跳转到目标路由」的执行器；返回退订函数 */
export function onWindowNav(appId: string, fn: NavHandler): () => void {
  let set = commands.get(appId)
  if (!set) {
    set = new Set()
    commands.set(appId, set)
  }
  set.add(fn)
  return () => {
    const cur = commands.get(appId)
    if (!cur) return
    cur.delete(fn)
    if (cur.size === 0) commands.delete(appId)
  }
}

/**
 * 直接跳到目标路径（不是前进 / 后退）。
 *
 * 和 `emitWindowNav` 共用一条历史栈与同一个序号：目标路径作为新的一条入栈，应用随后
 * 回报同一路径时被 `expected` 消费掉，不会把栈撑成两条。连点同一目标也会因为序号变化
 * 而真的重新挂载，不会看起来没反应。
 *
 * 返回是否有适配器接管；没人接管时调用方自行决定退化方式（通常是重置为入口）。
 */
export function gotoWindowPath(appId: string, path: string): boolean {
  const target = path || '/'
  const handlers = commands.get(appId)
  if (!handlers || handlers.size === 0) return false
  const stack = stackFor(appId, target)
  stack.entries = stack.entries.slice(0, stack.index + 1)
  if (stack.entries[stack.index] !== target) stack.entries.push(target)
  stack.index = stack.entries.length - 1
  stack.expected = target
  stack.confirmed = true
  seq += 1
  publish(appId)
  for (const fn of [...handlers]) fn('goto', target, seq)
  return true
}

/** 返回是否有适配器接管；没人接管时不挪指针，免得按钮状态和实际页面对不上 */
export function emitWindowNav(appId: string, dir: NavDirection): boolean {
  const handlers = commands.get(appId)
  if (!handlers || handlers.size === 0) return false
  const stack = stackFor(appId)
  const to = stack.index + (dir === 'back' ? -1 : 1)
  if (to < 0 || to >= stack.entries.length) return false
  stack.index = to
  stack.expected = stack.entries[to]
  seq += 1
  publish(appId)
  for (const fn of [...handlers]) fn(dir, stack.entries[to], seq)
  return true
}
