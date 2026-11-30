/**
 * 应用打开次数：启动台与快捷应用按「用得多的在前」排序。
 *
 * 计数只在 `openApp` 成功受理时加一，Dock / 启动台 / 快捷应用 / 组件入口走的是
 * 同一条路，所以不需要在每个入口各记一次。数据跟着偏好一起存：本机 localStorage
 * 立即生效，远端可用时按用户同步；读取时过滤掉已下线的应用与脏数据。
 *
 * 同次数时保持 `APPS` 的注册顺序——排序稳定，不会让没打开过的应用每次都换位置。
 */
import { useMemo, useSyncExternalStore } from 'react'
import { APPS, APP_MAP, type AppMeta } from '../apps/meta'
import { readPref, subscribePrefs, writePref } from './preferences'

/** 快捷应用卡片最多展示几个应用 */
export const QUICK_APP_MAX = 12

const KEY = 'uiam-app-usage'
type Counts = Record<string, number>

function normalize(raw: unknown): Counts {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Counts = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!APP_MAP[id]) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    out[id] = Math.floor(value)
  }
  return out
}

function same(a: Counts, b: Counts): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

let counts: Counts = normalize(readPref<unknown>(KEY, {}))
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((fn) => fn())
}

/** 打开一次应用就累加；未知 id 直接忽略，不产生垃圾数据 */
export function recordAppOpen(id: string) {
  if (!APP_MAP[id]) return
  counts = { ...counts, [id]: (counts[id] ?? 0) + 1 }
  // 先更新快照再写盘：writePref 会同步广播，订阅者看到的必须是新值
  writePref(KEY, counts)
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getSnapshot = () => counts

/** 订阅次数表；写入、远端 hydrate、其它标签页改动都会触发 */
export function useAppUsage(): Counts {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** 按打开次数降序排列全部应用；同次数保留注册表顺序 */
export function useAppsByUsage(): AppMeta[] {
  const usage = useAppUsage()
  return useMemo(
    () => APPS.slice().sort((a, b) => (usage[b.id] ?? 0) - (usage[a.id] ?? 0)),
    [usage],
  )
}

// 远端偏好覆盖 / 其它标签页写入本地快照时，重新读取一次计数
subscribePrefs(() => {
  const next = normalize(readPref<unknown>(KEY, {}))
  if (same(next, counts)) return
  counts = next
  emit()
})
