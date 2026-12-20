/**
 * 当前登录用户的个人消息/报警收件箱。
 *
 * 数据只来自 msg-svr 的 `/msg/my/inbox/*`：用户身份由网关注入，前端不传 userId。
 * 实时提醒走 `/msg/my/sse`（EventSource，单向、自动重连、带 Last-Event-ID），
 * 断线期间漏掉的帧由服务端补发，列表仍是最终事实来源。
 * 桌面多个组件和顶栏共用一个 store，避免每个卡片各自轮询、各自弹重复提示。
 */
import { useSyncExternalStore } from 'react'
import { authHeaders, handleUnauthorized, readSession } from './auth-core'
import { rawJsonIntegerField } from './config-format'

export const MSG_API_BASE = (
  import.meta.env.VITE_MSG_API_BASE ?? (import.meta.env.PROD ? '/msg-rs-svr' : '')
).replace(/\/+$/, '')

export type MyMessageKind = 'message' | 'alarm'

export interface MyMessage {
  targetId: string
  deliveryId: string
  eventCode: string
  categoryCode?: string | null
  eventSourceCode?: string | null
  kind: MyMessageKind
  levelCode?: string | null
  levelValue?: number | null
  title: string
  content: string
  ext?: string | null
  businessId: string
  businessTriggerMs: string
  receiveMs: string
  read: boolean
}

export interface MyMessageSummary {
  unreadTotal: number
  unreadMessage: number
  unreadAlarm: number
  latestMessage?: MyMessage | null
  latestAlarm?: MyMessage | null
}

export interface InboxPage {
  list: MyMessage[]
  total: number
  pageNum: number
}

interface PageRx<T> {
  pageNum: string | number
  total: string | number
  list: T[]
}

interface Ro<T> {
  result: number
  msg?: string
  extra?: T
  code?: string
}

interface MessagesState {
  summary: MyMessageSummary
  /** 两种分类各自保留最近列表；切换分类/组件不丢失已加载内容 */
  lists: Record<MyMessageKind, MyMessage[]>
  loading: boolean
  refreshing: boolean
  error: string | null
  /** 服务不可用通常是网关尚未配置 /msg-rs-svr；与空收件箱明确区分 */
  available: boolean
  lastSyncMs: number
}

const EMPTY_SUMMARY: MyMessageSummary = {
  unreadTotal: 0,
  unreadMessage: 0,
  unreadAlarm: 0,
  latestMessage: null,
  latestAlarm: null,
}

const EMPTY_STATE: MessagesState = {
  summary: EMPTY_SUMMARY,
  lists: { message: [], alarm: [] },
  loading: true,
  refreshing: false,
  error: null,
  available: true,
  lastSyncMs: 0,
}

const POLL_MS = 20_000
const MAX_LIST = 30
const listeners = new Set<() => void>()
let state = EMPTY_STATE
let started = false
let timer: number | undefined
let inFlight: Promise<void> | null = null
let inFlightGeneration = -1
let refreshAgain = false
let mutationSeq = 0
let stream: EventSource | null = null
let reconnectTimer: number | undefined
let reconnectAttempt = 0
let activeUserId = ''
let sessionGeneration = 0
export interface DesktopNotificationPayload {
  title: string
  content: string
  kind: MyMessageKind
  /** 精确字符串 ID；非持久化即时消息没有该字段。 */
  deliveryId?: string
}

let toastHandler: ((notification: DesktopNotificationPayload) => void) | null = null
let seenLive = new Set<string>()
let hasSynced = false

function emit(next: MessagesState) {
  state = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  ensureStarted()
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot() {
  return state
}

export function useMyMessages() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function setMessageToastHandler(
  handler: ((notification: DesktopNotificationPayload) => void) | null,
) {
  toastHandler = handler
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${MSG_API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...authHeaders(), ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  })
  const text = await res.text()
  let payload: Ro<T> | undefined
  try {
    payload = text ? (JSON.parse(text) as Ro<T>) : undefined
  } catch {
    throw new Error(`消息服务返回异常（HTTP ${res.status}）`)
  }
  if (res.status === 401 || payload?.code === 'ADM00005') {
    handleUnauthorized()
    throw new Error('登录状态已失效')
  }
  if (!res.ok || payload?.result !== 1) {
    throw new Error(payload?.msg || `消息服务暂不可用（HTTP ${res.status}）`)
  }
  // 已读动作返回 Ro<()>，没有 extra；查询接口由调用方保证 extra 存在。
  return payload.extra as T
}

function sameItem(a: MyMessage, b: MyMessage) {
  return a.targetId === b.targetId && a.read === b.read && a.title === b.title
}

async function refresh(): Promise<void> {
  // AuthProvider 的 storage 事件与焦点回调可能稍后才到；任何刷新入口都先核对
  // 当前会话，避免跨标签页退出/换号后仍用旧 activeUserId 发请求。
  if ((readSession()?.userId || '') !== activeUserId) {
    syncUser()
    return
  }
  const generation = sessionGeneration
  if (!isCurrent(generation)) return
  if (inFlight && inFlightGeneration === generation) {
    refreshAgain = true
    return inFlight
  }
  const mutationAtStart = mutationSeq
  const task = (async () => {
    const first = !hasSynced
    emit({ ...state, loading: first, refreshing: !first })
    try {
      const [summary, messagePage, alarmPage] = await Promise.all([
        request<MyMessageSummary>('/msg/my/inbox/summary'),
        request<PageRx<MyMessage>>('/msg/my/inbox/page?kind=message&pageNum=1&pageSize=20'),
        request<PageRx<MyMessage>>('/msg/my/inbox/page?kind=alarm&pageNum=1&pageSize=20'),
      ])
      if (!isCurrent(generation)) return
      if (mutationSeq === mutationAtStart) {
        const lists = {
          message: mergeList(state.lists.message, messagePage.list),
          alarm: mergeList(state.lists.alarm, alarmPage.list),
        }
        detectLiveToast(summary, lists)
        hasSynced = true
        emit({
          summary,
          lists,
          loading: false,
          refreshing: false,
          error: null,
          available: true,
          lastSyncMs: Date.now(),
        })
      } else {
        refreshAgain = true
      }
    } catch (error) {
      if (!isCurrent(generation)) return
      // 轮询失败不能把已经加载的列表清空，也不能把服务不可用伪装成空收件箱。
      emit({
        ...state,
        loading: false,
        refreshing: false,
        available: false,
        error: error instanceof Error ? error.message : '消息服务暂不可用',
      })
    } finally {
      if (inFlightGeneration === generation) {
        inFlight = null
        inFlightGeneration = -1
      }
      if (isCurrent(generation)) {
        if (refreshAgain || mutationSeq !== mutationAtStart) {
          refreshAgain = false
          void refresh()
        } else {
          emit({ ...state, loading: false, refreshing: false })
        }
      }
    }
  })()
  inFlight = task
  inFlightGeneration = generation
  return task
}

function isCurrent(generation: number) {
  return started && generation === sessionGeneration && Boolean(activeUserId)
}

function mergeList(previous: MyMessage[], incoming: MyMessage[]) {
  // 服务端按时间倒序返回；已读操作可能先于下一次摘要刷新，合并时以服务端状态为准。
  const map = new Map(incoming.map((item) => [item.targetId, item]))
  for (const item of previous) {
    if (!map.has(item.targetId) && map.size < MAX_LIST) map.set(item.targetId, item)
  }
  return [...map.values()]
    .sort((a, b) => Number(b.receiveMs) - Number(a.receiveMs) || b.targetId.localeCompare(a.targetId))
    .slice(0, MAX_LIST)
}

/** 轮询发现的新记录也提示，但首次加载只建立基线，不把历史消息全弹一遍。 */
function rememberSeen(item: MyMessage) {
  seenLive.add(item.targetId)
  if (item.deliveryId) seenLive.add(`delivery:${item.deliveryId}`)
}

function detectLiveToast(summary: MyMessageSummary, lists: Record<MyMessageKind, MyMessage[]>) {
  const candidates = [summary.latestMessage, summary.latestAlarm].filter(Boolean) as MyMessage[]
  if (!hasSynced) {
    for (const item of [...lists.message, ...lists.alarm, ...candidates]) rememberSeen(item)
    return
  }
  for (const item of candidates) {
    const deliveryKey = `delivery:${item.deliveryId}`
    if (seenLive.has(item.targetId) || seenLive.has(deliveryKey)) continue
    rememberSeen(item)
    if (!item.read) {
      toastHandler?.({
        title: item.title,
        content: item.content,
        kind: item.kind,
        deliveryId: item.deliveryId,
      })
    }
  }
  if (seenLive.size > 500) seenLive = new Set([...seenLive].slice(-200))
}

async function markRead(kind: MyMessageKind, targetId: string, knownUnread = false) {
  if (!isCurrent(sessionGeneration)) return
  const generation = sessionGeneration
  const previous = state
  const operation = ++mutationSeq
  const current = state.lists[kind].find((item) => item.targetId === targetId)
  // 大窗分页里的较早记录可能尚未进入全局最近列表；调用方用当前行状态补足。
  const wasUnread = current ? !current.read : knownUnread
  const patchLatest = (item: MyMessage | null | undefined) =>
    item?.targetId === targetId ? { ...item, read: true } : item
  const lists = {
    ...state.lists,
    [kind]: state.lists[kind].map((item) =>
      item.targetId === targetId ? { ...item, read: true } : item,
    ),
  }
  const summary = {
    ...state.summary,
    ...(wasUnread
      ? {
          unreadTotal: Math.max(0, state.summary.unreadTotal - 1),
          [kind === 'alarm' ? 'unreadAlarm' : 'unreadMessage']: Math.max(
            0,
            (kind === 'alarm' ? state.summary.unreadAlarm : state.summary.unreadMessage) - 1,
          ),
        }
      : {}),
    latestMessage: kind === 'message' ? patchLatest(state.summary.latestMessage) : state.summary.latestMessage,
    latestAlarm: kind === 'alarm' ? patchLatest(state.summary.latestAlarm) : state.summary.latestAlarm,
  }
  emit({ ...state, lists, summary })
  try {
    await request<void>(`/msg/my/inbox/${encodeURIComponent(targetId)}/read`, { method: 'POST' })
    if (isCurrent(generation)) void refresh()
  } catch (error) {
    if (isCurrent(generation)) {
      // 若期间还有其他已读操作，不能用旧快照覆盖它们；重新拉取由服务端对账。
      if (mutationSeq === operation) emit(previous)
      else void refresh()
    }
    throw error
  }
}

async function markAllRead(kind?: MyMessageKind) {
  if (!isCurrent(sessionGeneration)) return
  const generation = sessionGeneration
  const previous = state
  const operation = ++mutationSeq
  const kinds: MyMessageKind[] = kind ? [kind] : ['message', 'alarm']
  const lists = { ...state.lists }
  const summary = {
    ...state.summary,
    latestMessage: kinds.includes('message') && state.summary.latestMessage
      ? { ...state.summary.latestMessage, read: true }
      : state.summary.latestMessage,
    latestAlarm: kinds.includes('alarm') && state.summary.latestAlarm
      ? { ...state.summary.latestAlarm, read: true }
      : state.summary.latestAlarm,
  }
  for (const k of kinds) {
    lists[k] = lists[k].map((item) => ({ ...item, read: true }))
    const count = k === 'alarm' ? summary.unreadAlarm : summary.unreadMessage
    summary.unreadTotal = Math.max(0, summary.unreadTotal - count)
    if (k === 'alarm') summary.unreadAlarm = 0
    else summary.unreadMessage = 0
  }
  emit({ ...state, lists, summary })
  try {
    const query = kind ? `?kind=${kind}` : ''
    await request<{ updated: number }>(`/msg/my/inbox/read-all${query}`, { method: 'POST' })
    if (isCurrent(generation)) void refresh()
  } catch (error) {
    if (isCurrent(generation)) {
      if (mutationSeq === operation) emit(previous)
      else void refresh()
    }
    throw error
  }
}

function ensureStarted() {
  if (started) return
  const userId = readSession()?.userId || ''
  if (!userId) return
  started = true
  activeUserId = userId
  sessionGeneration += 1
  const generation = sessionGeneration
  void refresh()
  timer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void refresh()
  }, POLL_MS)
  window.addEventListener('focus', onVisible)
  document.addEventListener('visibilitychange', onVisible)
  connectStream(generation)
}

/** 跨标签页登录变化时，在焦点/轮询入口同步会话；返回是否发生了切换。 */
function syncUser(): boolean {
  const userId = readSession()?.userId || ''
  if (started && userId === activeUserId) return false
  stopForSessionChange()
  emit(EMPTY_STATE)
  if (listeners.size > 0 && userId) ensureStarted()
  return true
}

function onVisible() {
  if (document.visibilityState !== 'visible') return
  if (syncUser()) return
  void refresh()
  if (started && !stream) {
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer)
      reconnectTimer = undefined
    }
    reconnectAttempt = 0
    connectStream(sessionGeneration)
  }
}

function stopForSessionChange() {
  sessionGeneration += 1
  activeUserId = ''
  started = false
  if (stream) detachStream(stream)
  stream = null
  if (reconnectTimer) window.clearTimeout(reconnectTimer)
  reconnectTimer = undefined
  if (timer) window.clearInterval(timer)
  timer = undefined
  window.removeEventListener('focus', onVisible)
  document.removeEventListener('visibilitychange', onVisible)
  hasSynced = false
  refreshAgain = false
  mutationSeq += 1
  seenLive.clear()
  state = EMPTY_STATE
}

function detachStream(source: EventSource) {
  source.onopen = null
  source.onmessage = null
  source.onerror = null
  source.close()
}

function connectStream(generation: number) {
  if (!isCurrent(generation) || stream || document.visibilityState === 'hidden') return
  let source: EventSource
  try {
    // 同源请求，浏览器自动带 adm 的 HttpOnly Cookie；网关验签后注入 X-User-Id。
    source = new EventSource(`${MSG_API_BASE}/msg/my/sse`, { withCredentials: true })
  } catch {
    scheduleReconnect(generation)
    return
  }
  stream = source
  source.onopen = () => {
    if (!isCurrent(generation) || stream !== source) return
    reconnectAttempt = 0
    // 重连成功先拉一次：断线窗口里的帧可能没补全，列表才是事实来源。
    void refresh()
  }
  // 服务端只发具名事件，默认 onmessage 不会触发。
  source.addEventListener('desktop-notification', (event) => {
    if (!isCurrent(generation) || stream !== source) return
    try {
      const raw = String((event as MessageEvent).data)
      // 必须在 JSON.parse 之前取原始数字：雪花 ID 超出安全整数范围，解析后
      // 末位会变化，无法再和收件箱返回的字符串 deliveryId 去重。
      // Last-Event-ID 由服务端定义为同一个投递 ID，优先使用这个纯文本帧头。
      const eventId = String((event as MessageEvent).lastEventId || '').trim()
      const deliveryId = (/^\d+$/.test(eventId) ? eventId : null)
        ?? rawJsonIntegerField(raw, 'deliveryId')
        ?? undefined
      const data = JSON.parse(raw) as {
        type?: string
        kind?: MyMessageKind
        title?: string
        content?: string
      }
      const kind = data.kind === 'alarm' ? 'alarm' : 'message'
      // 只有持久化消息能用 deliveryId 与轮询结果去重。非持久化消息没有 ID，
      // 也不会出现在历史列表里，必须逐条提醒，不能把所有 null 合并成一条。
      const deliveryKey = deliveryId ? `delivery:${deliveryId}` : ''
      if (deliveryKey && seenLive.has(deliveryKey)) return
      if (deliveryKey) seenLive.add(deliveryKey)
      toastHandler?.({ title: data.title || '新消息', content: data.content || '', kind, deliveryId })
      // 持久化消息稍后即可查询；非持久化消息刷新不到也不影响刚才的即时提醒。
      window.setTimeout(() => {
        if (isCurrent(generation)) void refresh()
      }, 250)
    } catch {
      // 忽略解析不了的帧；连接本身由 EventSource 维护。
    }
  })
  // EventSource 自带重连；只有它彻底放弃（readyState=CLOSED，例如服务端返回 4xx/5xx）
  // 时才由我们兜底重建，否则可能永久停更。
  source.onerror = () => {
    if (stream !== source) return
    if (source.readyState !== EventSource.CLOSED) return
    detachStream(source)
    stream = null
    scheduleReconnect(generation)
  }
}

function scheduleReconnect(generation: number) {
  if (!isCurrent(generation) || reconnectTimer) return
  const delay = Math.min(30_000, 2_000 * 2 ** reconnectAttempt)
  reconnectAttempt += 1
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = undefined
    if (isCurrent(generation)) connectStream(generation)
  }, delay)
}

async function queryPage(options: {
  kind: MyMessageKind
  unreadOnly?: boolean
  pageNum?: number
  pageSize?: number
}): Promise<InboxPage> {
  if (!isCurrent(sessionGeneration)) throw new Error('登录状态已失效')
  const params = new URLSearchParams({
    kind: options.kind,
    pageNum: String(options.pageNum ?? 1),
    pageSize: String(options.pageSize ?? 20),
  })
  if (options.unreadOnly) params.set('unreadOnly', 'true')
  const page = await request<PageRx<MyMessage>>(`/msg/my/inbox/page?${params.toString()}`)
  return {
    list: page.list ?? [],
    total: Number(page.total ?? 0),
    pageNum: Number(page.pageNum ?? options.pageNum ?? 1),
  }
}

export const myMessages = {
  refresh: () => refresh(),
  queryPage,
  markRead,
  markAllRead,
  /** 登录用户变化时由 AuthProvider 调用；不依赖 React 组件是否挂载。 */
  reset: () => {
    stopForSessionChange()
    emit(EMPTY_STATE)
    if (listeners.size > 0 && readSession()?.userId) ensureStarted()
  },
}

// 供测试与去重逻辑使用，不暴露任何用户标识。
export const __private = { sameItem }
