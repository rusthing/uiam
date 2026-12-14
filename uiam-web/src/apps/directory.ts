/**
 * 应用目录：从 adm 拉「这台桌面该有哪些应用」。
 *
 * ## 为什么在这里而不是在路由里
 *
 * 目录决定 Dock、启动台、窗口标题、打开次数统计的输入，属于**注册表**的一部分，
 * 不是某个页面的数据。所以拉取放在启动阶段（`main.tsx` 的副作用导入 + `loadDirectory`），
 * 结果通过 `applyDirectory` 进 `meta.ts`，壳层照旧同步查表。
 *
 * ## 失败不再把授权抹平
 *
 * 已登录时目录为空、403、网络错都按「这次没有授权应用」处理：受管应用从桌面撤下，
 * 个人快捷方式仍可用；401 走统一会话失效回登录页。只有开发免登录（没有 adm 会话）
 * 才回落 `BUILTIN_APPS`，避免本地开发时桌面空白。`status` 用于在设置页解释原因。
 *
 * ## 归一化
 *
 * 后端回来的东西一律当不可信：`code` 必须是 `[a-z0-9-]`（它同时是窗口 id、偏好键、
 * 联邦模块键，带 `/` 或空格会污染 localStorage 与路由）；`homeUrl` / `icon` 只接受
 * 站内路径与 http(s)，`javascript:` 之类直接丢。
 */
import { useSyncExternalStore } from 'react'
import { ADM_API_BASE } from '../lib/api'
import { AUTH_REQUIRED, authHeaders, handleUnauthorized, readSession } from '../lib/auth-core'
import {
  applyDirectory,
  clearDirectory,
  markDirectoryUnavailable,
  resetDirectoryForAccount,
  type DirectoryRow,
} from './meta'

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
/** 联邦 remote 名 / 导出模块名：与 code 同一套字符约束，避免出现 `/` 拼进模块 id */
const MODULE_RE = /^[a-z0-9][a-z0-9-]{0,99}$/i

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
    // event 项目已下线；adm 数据库中的历史应用行清理前，先避免它重新出现在桌面。
    if (code === 'event') continue
    if (!CODE_RE.test(code) || seen.has(code)) continue
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 50) : ''
    if (!name) continue
    const clientType =
      typeof o.clientType === 'number' && o.clientType >= 1 && o.clientType <= 9
        ? Math.round(o.clientType)
        : 1
    const kind =
      typeof o.kind === 'number' && o.kind >= 1 && o.kind <= 9 ? Math.round(o.kind) : 1
    // 联邦三坐标必须同时合法才生效；只填一两个等同于没配，按 homeUrl 打开。
    // 后台已经做了三列的整组校验，这里再守一次：目录是可信边界之外的输入。
    const remoteName = typeof o.remoteName === 'string' && MODULE_RE.test(o.remoteName.trim())
      ? o.remoteName.trim()
      : ''
    const remoteModule = typeof o.remoteModule === 'string' && MODULE_RE.test(o.remoteModule.trim())
      ? o.remoteModule.trim()
      : ''
    const remoteEntry = safeUrl(o.remoteEntry)
    const complete = Boolean(remoteName && remoteModule && remoteEntry)

    seen.add(code)
    rows.push({
      code,
      name,
      clientType,
      kind,
      homeUrl: safeUrl(o.homeUrl) || null,
      icon: safeUrl(o.icon) || null,
      remoteName: complete ? remoteName : null,
      remoteModule: complete ? remoteModule : null,
      remoteEntry: complete ? remoteEntry : null,
      sortOrder: typeof o.sortOrder === 'number' && Number.isFinite(o.sortOrder) ? o.sortOrder : 0,
      remark: typeof o.remark === 'string' ? o.remark.trim().slice(0, 50) : null,
      // 雪花 ID 由后端序列化为字符串；不接受 number，避免 JS 精度丢失。
      appId: typeof o.appId === 'string' && /^\d{1,20}$/.test(o.appId) ? o.appId : undefined,
      authAdapter: typeof o.authAdapter === 'string' ? o.authAdapter : null,
      openMode: o.openMode === 'external' ? 'external' : 'iframe',
      personalEnabled: o.personalEnabled === true,
      personalConfigured: o.personalConfigured === true,
      sharedEnabled: o.sharedEnabled === true,
      sharedConfigured: o.sharedConfigured === true,
      allowSharedFallback: o.allowSharedFallback === true,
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

/** adm 侧应用范围变更后触发（联邦内与 adm-web 共享 window） */
export const DIRECTORY_CHANGED_EVENT = 'adm:app-directory-changed'

let requestSeq = 0

/** 拉一次应用目录。失败只改状态，不抛：调用方（启动流程）不该被它打断。 */
export async function loadDirectory(options: { reset?: boolean } = {}): Promise<void> {
  const seq = ++requestSeq
  const requestUserId = readSession()?.userId ?? null
  if (options.reset) resetDirectoryForAccount()
  setState({ ...state, status: 'loading', error: undefined })
  try {
    const res = await fetch(`${ADM_API_BASE}/adm/app/directory`, {
      method: 'GET',
      // 统一登录是 adm 下发的 HttpOnly Cookie，不设凭据就只是一次匿名请求；
      // 开发免登录时 authHeaders() 补 X-User-Id: 0，与其余接口保持同一身份口径。
      credentials: 'include',
      headers: { Accept: 'application/json', ...authHeaders() },
    })
    if (!res.ok) {
      if (res.status === 401) {
        // 登录前的探测请求不能把“没有身份”误判成“这个账号没有应用”，
        // 更不能触发固定栏持久化清空。旧请求晚到也不能清掉新会话。
        if (seq !== requestSeq || requestUserId !== (readSession()?.userId ?? null)) return
        // 已有会话却收到 401：仍走统一会话失效流程；只有登录前探测保持静默。
        if (requestUserId !== null) handleUnauthorized()
        setState({ ...state, status: requestUserId === null ? 'idle' : 'error', error: undefined })
        return
      }
      throw new Error(
        res.status === 401 || res.status === 403
          ? `没有读取应用目录的权限（HTTP ${res.status}）`
          : `应用目录请求失败（HTTP ${res.status}）`,
      )
    }
    const payload = (await res.json()) as RoLike
    if (seq !== requestSeq || requestUserId !== (readSession()?.userId ?? null)) return
    if (payload && typeof payload.result === 'number' && payload.result !== 1) {
      throw new Error(payload.msg || '应用目录返回失败')
    }
    const rows = normalize(payload?.extra)
    if (rows.length === 0) {
      // 已登录时空目录就是「这个账号没有被授权应用」；不能拿内置清单顶上。
      applyDirectory([])
      setState({ status: 'empty', rows: [], loadedMs: Date.now() })
      return
    }
    applyDirectory(rows)
    setState({ status: 'ready', rows, loadedMs: Date.now() })
  } catch (e) {
    if (seq !== requestSeq || requestUserId !== (readSession()?.userId ?? null)) return
    // 只有本地免登录才允许内置兜底；生产里 failure 不能变成「看起来正常」。
    if (!AUTH_REQUIRED) clearDirectory()
    else markDirectoryUnavailable()
    setState({
      status: 'error',
      rows: [],
      error: (e as Error).message || '应用目录请求失败',
      loadedMs: state.loadedMs,
    })
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(DIRECTORY_CHANGED_EVENT, () => void loadDirectory())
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
