/**
 * 桌面「我发起的」：我自己提的单子现在卡在谁手上。
 *
 * 与待办相反的方向——待办是「别人要我办」，这里是「我提的单子别人办」。事实源仍然是
 * smw 的实例台账，只读聚合 `/smw/instance/mine/page`：发起人由网关注入身份、服务端
 * 取，前端不传 userId，也就查不到别人的单子。
 *
 * 不轮询角标：发起人关心的是「卡住没有」，不是「有没有新东西」，打开面板时拉一次即可。
 */
import { useSyncExternalStore } from 'react'
import { authHeaders, handleUnauthorized, readSession } from './auth-core'
import {
  EMPTY_STARTED_STATE,
  normalizeStarted,
  type PageRx,
  type StartedState,
} from './started-shape'

export type { StartedItem, StartedTask } from './started-shape'

const SMW_API_BASE = (
  import.meta.env.VITE_SMW_API_BASE ?? (import.meta.env.PROD ? '/smw-svr' : '')
).replace(/\/+$/, '')

const LIST_LIMIT = 20

interface Ro<T> {
  result: number
  msg?: string
  extra?: T
  code?: string
}

const listeners = new Set<() => void>()
let state: StartedState = EMPTY_STARTED_STATE
let activeUserId = ''
let generation = 0
let inFlight: Promise<void> | null = null

function emit(next: StartedState) {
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
    throw new Error(`工作流服务返回异常（HTTP ${res.status}）`)
  }
  if (res.status === 401 || payload?.code === 'ADM00005') {
    handleUnauthorized()
    throw new Error('登录状态已失效')
  }
  if (res.status === 403 || payload?.code === 'SMW_FORBIDDEN') {
    throw new Error('没有查看本人申请的权限，请联系管理员分配“人工任务”权限')
  }
  if (!res.ok || payload?.result !== 1) {
    throw new Error(payload?.msg || `工作流服务暂不可用（HTTP ${res.status}）`)
  }
  return payload.extra as T
}

/** 打开发起面板时拉一次；同一时刻只放一发请求。 */
export async function refreshStarted(): Promise<void> {
  const userId = readSession()?.userId || ''
  if (userId !== activeUserId) {
    activeUserId = userId
    generation += 1
    emit({ ...EMPTY_STARTED_STATE, loading: Boolean(userId) })
    if (!userId) return
  }
  if (!userId) return
  if (inFlight) return inFlight
  const token = generation
  const first = !state.loaded
  emit({ ...state, loading: first, refreshing: !first })
  const task = (async () => {
    try {
      const page = await request<PageRx>(`/smw/instance/mine/page?limit=${LIST_LIMIT}&offset=0`)
      if (!isCurrent(token)) return
      emit({
        ...state,
        ...normalizeStarted(page),
        loading: false,
        refreshing: false,
        loaded: true,
        error: null,
        available: true,
      })
    } catch (error) {
      if (!isCurrent(token)) return
      emit({
        ...state,
        loading: false,
        refreshing: false,
        loaded: true,
        available: false,
        error: error instanceof Error ? error.message : '工作流服务暂不可用',
      })
    } finally {
      inFlight = null
    }
  })()
  inFlight = task
  return task
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // 登录用户变了就清空，避免下一个人看到上一个人的单子（哪怕只有一帧）。
  const userId = readSession()?.userId || ''
  if (userId !== activeUserId) {
    activeUserId = userId
    generation += 1
    emit({ ...EMPTY_STARTED_STATE, loading: Boolean(userId) })
  }
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot() {
  return state
}

export function useMyStarted() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export const myStarted = { refreshStarted }
