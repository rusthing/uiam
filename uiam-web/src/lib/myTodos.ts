/**
 * 桌面统一待办：跨应用的“需要我办的事”。
 *
 * 事实源只有一个——smw 的状态机任务台账。这里不缓存状态、不发状态更新，只把
 * `/smw/inbox/*` 的结果整理成角标和列表：某个任务签收或办完之后，下一轮刷新自然
 * 就少了，不需要在桌面上再造一套“已处理”标记。
 *
 * 身份由网关注入，前端不传 userId；未登录或网关没配 /smw-rs-svr 时，面板显示
 * “待办服务暂不可用”，而不是伪装成“暂无待办”。
 */
import { useSyncExternalStore } from 'react'
import {
  normalizeCounts, normalizeItems,
  type CountsRx, type PageRx, type TodoCount, type TodoItem,
} from './todo-shape'

export type { TodoCount, TodoItem }
export { normalizeCounts, normalizeItems }
import { authHeaders, handleUnauthorized, readSession } from './auth-core'

export const SMW_API_BASE = (
  import.meta.env.VITE_SMW_API_BASE ?? (import.meta.env.PROD ? '/smw-rs-svr' : '')
).replace(/\/+$/, '')

interface Ro<T> {
  result: number
  msg?: string
  extra?: T
  code?: string
}

interface TodosState {
  counts: TodoCount[]
  pending: number
  claimed: number
  items: TodoItem[]
  loading: boolean
  refreshing: boolean
  /** 列表是否已为本轮打开拉过；角标轮询不拉列表 */
  listed: boolean
  error: string | null
  available: boolean
  lastSyncMs: number
}

const EMPTY_STATE: TodosState = {
  counts: [],
  pending: 0,
  claimed: 0,
  items: [],
  loading: true,
  refreshing: false,
  listed: false,
  error: null,
  available: true,
  lastSyncMs: 0,
}

const POLL_MS = 30_000
const LIST_LIMIT = 20
const listeners = new Set<() => void>()
let state = EMPTY_STATE
let started = false
let timer: number | undefined
let inFlight: Promise<void> | null = null
let activeUserId = ''
let generation = 0

function emit(next: TodosState) {
  state = next
  for (const listener of listeners) listener()
}

function isCurrent(token: number) {
  return token === generation && (readSession()?.userId || '') === activeUserId
}

async function request<T>(path: string): Promise<T> {
  const res = await fetch(`${SMW_API_BASE}${path}`, {
    credentials: 'include',
    headers: authHeaders(),
  })
  const text = await res.text()
  let payload: Ro<T> | undefined
  try {
    payload = text ? (JSON.parse(text) as Ro<T>) : undefined
  } catch {
    throw new Error(`待办服务返回异常（HTTP ${res.status}）`)
  }
  if (res.status === 401 || payload?.code === 'ADM00005') {
    handleUnauthorized()
    throw new Error('登录状态已失效')
  }
  if (res.status === 403 || payload?.code === 'SMW_FORBIDDEN') {
    throw new Error('没有待办查询权限，请联系管理员分配“人工任务”权限')
  }
  if (!res.ok || payload?.result !== 1) {
    throw new Error(payload?.msg || `待办服务暂不可用（HTTP ${res.status}）`)
  }
  return payload.extra as T
}

/** 角标只需要数量：轮询走 counts，避免每 30 秒拉一页任务。 */
export async function refreshCounts(): Promise<void> {
  if ((readSession()?.userId || '') !== activeUserId) {
    syncUser()
    return
  }
  const token = generation
  if (inFlight) return inFlight
  const first = !state.lastSyncMs
  emit({ ...state, loading: first, refreshing: !first })
  const task = (async () => {
    try {
      const counts = await request<CountsRx>('/smw/inbox/counts?status=all')
      if (!isCurrent(token)) return
      emit({
        ...state,
        ...normalizeCounts(counts),
        loading: false,
        refreshing: false,
        error: null,
        available: true,
        lastSyncMs: Date.now(),
      })
    } catch (error) {
      if (!isCurrent(token)) return
      emit({
        ...state,
        loading: false,
        refreshing: false,
        available: false,
        error: error instanceof Error ? error.message : '待办服务暂不可用',
      })
    } finally {
      inFlight = null
    }
  })()
  inFlight = task
  return task
}

/** 打开面板时拉一次列表；计数与列表同一个接口口径（待签收 + 已签收）。 */
export async function refreshList(): Promise<void> {
  const token = generation
  emit({ ...state, refreshing: true })
  try {
    const [counts, page] = await Promise.all([
      request<CountsRx>('/smw/inbox/counts?status=all'),
      request<PageRx>(`/smw/inbox/page?status=all&limit=${LIST_LIMIT}&offset=0`),
    ])
    if (!isCurrent(token)) return
    emit({
      ...state,
      ...normalizeCounts(counts),
      items: normalizeItems(page),
      listed: true,
      loading: false,
      refreshing: false,
      error: null,
      available: true,
      lastSyncMs: Date.now(),
    })
  } catch (error) {
    if (!isCurrent(token)) return
    emit({
      ...state,
      loading: false,
      refreshing: false,
      available: false,
      error: error instanceof Error ? error.message : '待办服务暂不可用',
    })
  }
}

function restartTimer() {
  if (timer !== undefined) window.clearInterval(timer)
  timer = window.setInterval(() => { void refreshCounts() }, POLL_MS)
}

function syncUser() {
  const userId = readSession()?.userId || ''
  if (userId === activeUserId) return
  activeUserId = userId
  generation += 1
  emit({ ...EMPTY_STATE, loading: Boolean(userId) })
  if (!userId) {
    if (timer !== undefined) window.clearInterval(timer)
    timer = undefined
    return
  }
  void refreshCounts()
  restartTimer()
}

function ensureStarted() {
  if (started) return
  started = true
  syncUser()
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', () => { void refreshCounts() })
    window.addEventListener('storage', syncUser)
  }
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

export function useMyTodos() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export const myTodos = { refreshCounts, refreshList }
