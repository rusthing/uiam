/**
 * 应用目录：从 adm 拉「这台桌面该有哪些应用」。
 *
 * ## 为什么在这里而不是在路由里
 *
 * 目录决定 Dock、启动台、窗口标题、打开次数统计的输入，属于**注册表**的一部分，
 * 不是某个页面的数据。所以拉取放在启动阶段（`main.tsx` 的副作用导入 + `loadDirectory`），
 * 结果通过 `applyDirectory` 进 `meta.ts`，壳层照旧同步查表。
 *
 * ## 三种失败都不该让桌面变空
 *
 * 没登录（401）、没权限（403 / authz 打开后目录被拦）、网关或后台不可用（网络错误）、
 * 目录表还没跑迁移（空数组）——一律回落 `BUILTIN_APPS`。`status` 只用于在设置页和
 * 启动台给出「为什么用的是内置清单」，不阻塞任何操作。
 *
 * ## 归一化
 *
 * 后端回来的东西一律当不可信：`code` 必须是 `[a-z0-9-]`（它同时是窗口 id、偏好键、
 * 联邦模块键，带 `/` 或空格会污染 localStorage 与路由）；`homeUrl` / `icon` 只接受
 * 站内路径与 http(s)，`javascript:` 之类直接丢。
 */
import { useSyncExternalStore } from 'react'
import { ADM_API_BASE } from '../lib/api'
import { applyDirectory, type DirectoryRow } from './meta'

export type DirectoryStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error'

export interface DirectoryState {
  status: DirectoryStatus
  /** 已生效的目录行（`status === 'ready'` 时才有内容） */
  rows: DirectoryRow[]
  /** 失败原因，给设置页显示，不弹窗 */
  error?: string
  /** 上次成功拉取的时间戳（毫秒），0 表示从没成功过 */
  loadedMs: number
}

const CODE_RE = /^[a-z0-9][a-z0-9-]{0,49}$/i

let state: DirectoryState = { status: 'idle', rows: [], loadedMs: 0 }
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((fn) => fn())
}

function setState(next: DirectoryState) {
  state = next
  emit()
}

/** 站内路径或 http(s)；其它一律当作没填 */
function safeUrl(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const url = raw.trim()
  if (!url) return ''
  if (/^(javascript|data|vbscript|file|about):/i.test(url)) return ''
  if (url.startsWith('//')) return ''
  if (url.startsWith('/')) return url
  return /^https?:\/\//i.test(url) ? url : ''
}

function normalize(raw: unknown): DirectoryRow[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const rows: DirectoryRow[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const code = typeof o.code === 'string' ? o.code.trim() : ''
    if (!CODE_RE.test(code) || seen.has(code)) continue
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 50) : ''
    if (!name) continue
    const clientType =
      typeof o.clientType === 'number' && o.clientType >= 1 && o.clientType <= 9
        ? Math.round(o.clientType)
        : 1
    const kind =
      typeof o.kind === 'number' && o.kind >= 1 && o.kind <= 9 ? Math.round(o.kind) : 1
    seen.add(code)
    rows.push({
      code,
      name,
      clientType,
      kind,
      homeUrl: safeUrl(o.homeUrl) || null,
      icon: safeUrl(o.icon) || null,
      sortOrder: typeof o.sortOrder === 'number' && Number.isFinite(o.sortOrder) ? o.sortOrder : 0,
      remark: typeof o.remark === 'string' ? o.remark.trim().slice(0, 50) : null,
    })
  }
  // 后端已按 sortOrder 排过，这里再排一次：目录可能被别的消费方拼过，别信顺序
  return rows.sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
}

interface RoLike {
  result?: number
  msg?: string
  extra?: unknown
}

/** 拉一次应用目录。失败只改状态，不抛：调用方（启动流程）不该被它打断。 */
export async function loadDirectory(): Promise<void> {
  setState({ ...state, status: 'loading', error: undefined })
  try {
    const res = await fetch(`${ADM_API_BASE}/adm/app/directory`, {
      method: 'GET',
      // 统一登录是 adm 下发的 HttpOnly Cookie，不设凭据就只是一次匿名请求
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      throw new Error(
        res.status === 401 || res.status === 403
          ? `没有读取应用目录的权限（HTTP ${res.status}）`
          : `应用目录请求失败（HTTP ${res.status}）`,
      )
    }
    const payload = (await res.json()) as RoLike
    if (payload && typeof payload.result === 'number' && payload.result !== 1) {
      throw new Error(payload.msg || '应用目录返回失败')
    }
    const rows = normalize(payload?.extra)
    if (rows.length === 0) {
      // 空目录 ≠ 「桌面应该空着」：更可能是迁移没跑或全被停用了。
      // 保留内置清单，并在设置页说明，比给用户一个空桌面安全。
      applyDirectory([])
      setState({ status: 'empty', rows: [], loadedMs: Date.now() })
      return
    }
    applyDirectory(rows)
    setState({ status: 'ready', rows, loadedMs: Date.now() })
  } catch (e) {
    applyDirectory([])
    setState({
      status: 'error',
      rows: [],
      error: (e as Error).message || '应用目录请求失败',
      loadedMs: state.loadedMs,
    })
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getSnapshot = () => state

/** 目录状态；设置页与启动台空态用它解释「现在是哪份清单在生效」 */
export function useDirectory(): DirectoryState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
