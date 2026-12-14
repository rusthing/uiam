/**
 * 路由剪贴板：在网关配置里「复制一条路由」，再粘到某个监听器下。
 *
 * 为什么不用系统剪贴板：这里复制的是**七个 JSON 字段加认证/启停状态**，不是一段
 * 给人读的文本。系统剪贴板一旦被别的应用覆盖，粘贴就会失败；而且换一台浏览器
 * 就没有了。localStorage 让它在刷新页面、切换实例后仍然在，且不会和用户复制的
 * 普通文本互相打架。
 *
 * 存的是**规范化后的路由字段**，不是整个 `Route`：`id` / `listenerId` / `sortNo`
 * 都是「源路由」的身份，粘到目标监听器时不能带过去，否则会覆盖错对象或打乱顺序。
 */
import type { Route } from './types'

export interface RouteClipSource {
  gatewayName: string
  gatewayCode: string
  listenerLabel: string
}

export interface RouteClip {
  name: string
  matcherJson: string
  toJson: string
  logJson: string | null
  filtersJson: string | null
  timeoutJson: string | null
  limitJson: string | null
  apiJson: string | null
  appCode: string | null
  /** 身份模式：null = 随实例默认，passthrough / optional 见 RouteForm */
  identityMode: string | null
  auth: boolean | null
  enabled: boolean
  source: RouteClipSource
  copiedAt: number
}

const STORAGE_KEY = 'uiam-route-clipboard'

/** 已解析的快照。`undefined` = 还没读过 localStorage；`null` = 读过了，里面没有 */
let snapshot: RouteClip | null | undefined
const subscribers = new Set<() => void>()

function emit() {
  for (const fn of subscribers) fn()
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function parse(raw: string): RouteClip | null {
  try {
    const value = JSON.parse(raw) as Partial<RouteClip> | null
    // 只校验真正会影响粘贴结果的字段；source / copiedAt 是展示信息，坏了也不影响用
    if (
      !value ||
      typeof value.name !== 'string' ||
      typeof value.matcherJson !== 'string' ||
      typeof value.toJson !== 'string'
    ) {
      return null
    }
    return {
      name: value.name,
      matcherJson: value.matcherJson,
      toJson: value.toJson,
      logJson: nullableString(value.logJson),
      filtersJson: nullableString(value.filtersJson),
      timeoutJson: nullableString(value.timeoutJson),
      limitJson: nullableString(value.limitJson),
      apiJson: nullableString(value.apiJson),
      appCode: nullableString(value.appCode),
      identityMode: nullableString(value.identityMode),
      auth: value.auth === true ? true : value.auth === false ? false : null,
      enabled: value.enabled !== false,
      source: {
        gatewayName: typeof value.source?.gatewayName === 'string' ? value.source.gatewayName : '',
        gatewayCode: typeof value.source?.gatewayCode === 'string' ? value.source.gatewayCode : '',
        listenerLabel:
          typeof value.source?.listenerLabel === 'string' ? value.source.listenerLabel : '',
      },
      copiedAt: typeof value.copiedAt === 'number' ? value.copiedAt : 0,
    }
  } catch {
    return null
  }
}

function readStorage(): RouteClip | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? parse(raw) : null
  } catch {
    // 隐私模式 / 存储被禁用：复制能用，只是关掉页面就没了
    return null
  }
}

/** `useSyncExternalStore` 的 getSnapshot：只在第一次读 localStorage，之后一直用缓存。 */
export function getRouteClip(): RouteClip | null {
  if (snapshot === undefined) snapshot = readStorage()
  return snapshot
}

export function subscribeRouteClip(onChange: () => void): () => void {
  subscribers.add(onChange)
  return () => subscribers.delete(onChange)
}

/** 复制一条路由。`source` 只用于在粘贴确认框里说清「从哪来」。 */
export function copyRoute(route: Route, source: RouteClipSource): RouteClip {
  const next: RouteClip = {
    name: route.name,
    matcherJson: route.matcherJson,
    toJson: route.toJson,
    logJson: route.logJson ?? null,
    filtersJson: route.filtersJson ?? null,
    timeoutJson: route.timeoutJson ?? null,
    limitJson: route.limitJson ?? null,
    apiJson: route.apiJson ?? null,
    appCode: route.appCode ?? null,
    identityMode: route.identityMode ?? null,
    auth: route.auth,
    enabled: route.enabled,
    source,
    copiedAt: Date.now(),
  }
  snapshot = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 存不进去也不影响本次会话——内存里的 snapshot 已经是新的
  }
  emit()
  return next
}

/** 清空剪贴板（目前没有入口，留给将来「取消复制」或测试用）。 */
export function clearRouteClip() {
  snapshot = null
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 忽略
  }
  emit()
}

// 另一个标签页复制了路由：把本地缓存换掉，否则那个标签页的「粘贴」按钮会一直
// 拿旧内容。storage 事件只在别的标签页触发，自己写的时候走上面的 emit。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    snapshot = event.newValue ? parse(event.newValue) : null
    emit()
  })
}
