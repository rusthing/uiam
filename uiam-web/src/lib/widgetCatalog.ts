/**
 * 桌面 widget 目录与生效布局的远端入口。
 *
 * 定义不再是前端常量：由 uiam-svr 从 `uiam_widget` 下发，按来源区分内置与应用注册。
 * 生效布局同样来自服务端（用户 > 角色 > 默认），但**用户一旦自己摆过桌面就不覆盖**——
 * 是否应用远端布局由 `useWidgetLayout` 判断，这里只负责取数和广播。
 *
 * 取数失败不抛错：桌面仍用内置定义和 localStorage 布局，断网/后端未升级都能打开。
 */
import { ADM_API_BASE, API_BASE, ApiError, getOperatorId } from './api'
import { authHeaders } from './auth-core'

export type WidgetSize = 'small' | 'medium' | 'large' | 'xl'
export type RenderType = 'builtin' | 'iframe' | 'data' | 'placeholder'

export interface CatalogWidget {
  id: string
  source: string
  code: string
  name: string
  description: string
  category: string
  renderType: RenderType
  renderTarget: string | null
  defaultSize: WidgetSize
  sizes: WidgetSize[]
  sortOrder: number
  enabled: boolean
}

export interface CatalogLayoutItem {
  source: string
  code: string
  size: WidgetSize
  x: number
  y: number
}

export interface CatalogLayout {
  source: 'user' | 'role' | 'default'
  roleId: string
  roleName: string | null
  name: string
  version: number
  items: CatalogLayoutItem[]
}

/** adm 角色（只取作用域切换需要的字段） */
export interface RoleOption {
  id: string
  name: string
  sortOrder?: number
}

/** 保存默认/角色布局的载荷，字段与 UiamWidgetLayoutSaveDto 对齐 */
export interface ManagedLayoutPayload {
  roleId: string
  roleName: string | null
  name: string
  items: CatalogLayoutItem[]
  version: number
  enabled: boolean
  remark?: string | null
}

/** 内置组件用裸 code，应用组件用 `source:code`，避免不同来源撞编码 */
export function widgetKey(source: string, code: string): string {
  return source === 'uiam' ? code : `${source}:${code}`
}

function splitKey(key: string): { source: string; code: string } {
  const i = key.indexOf(':')
  return i < 0 ? { source: 'uiam', code: key } : { source: key.slice(0, i), code: key.slice(i + 1) }
}

const listeners = new Set<() => void>()

let catalog: CatalogWidget[] | null = null
let layout: CatalogLayout | null = null

export const DESKTOP_LAYOUT_QUERY_URN = 'GET:/uiam/widgets/layout/manage'
export const DESKTOP_LAYOUT_MODIFY_URN = 'PUT:/uiam/widgets/layout'

let permUrns: ReadonlySet<string> = new Set()
let permsLoaded = false
let permsLoading: Promise<void> | null = null
let permsForceRequested = false

/** 读取 /adm/auth/me 的权限 URN；失败按“没有管理权限”处理，不影响个人桌面。 */
export async function loadDesktopPerms(force = false): Promise<void> {
  if (permsLoaded && !force) return
  if (permsLoading) {
    // 登录后的强制刷新不能合并到登录前发出的旧请求；标记后在它结束时再取一次。
    if (force) permsForceRequested = true
    return permsLoading
  }
  permsForceRequested = false
  permsLoading = (async () => {
    try {
      const res = await fetch(`${ADM_API_BASE}/adm/auth/me`, {
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          ...authHeaders(),
          // 与 uiam 业务请求保持同一操作者；生产网关会覆盖客户端自带的身份头。
          'X-User-Id': getOperatorId(),
        },
      })
      if (!res.ok) {
        permUrns = new Set()
        return
      }
      const body = (await res.json()) as {
        result?: number | string
        extra?: { permUrns?: unknown } | null
      } | null
      if (!body || (body.result !== 1 && body.result !== '1')) {
        permUrns = new Set()
        return
      }
      const urns = body.extra?.permUrns
      permUrns = new Set(
        Array.isArray(urns) ? urns.filter((urn): urn is string => typeof urn === 'string') : [],
      )
    } catch {
      permUrns = new Set()
    } finally {
      permsLoaded = true
      notify()
    }
  })().finally(() => {
    permsLoading = null
  })
  await permsLoading
  if (permsForceRequested) {
    permsForceRequested = false
    await loadDesktopPerms(true)
  }
}

/** 当前账号是否持有某个权限 URN（`METHOD:path`）；同一份 `/adm/auth/me` 快照 */
export function hasPermUrn(urn: string): boolean {
  return permUrns.has(urn)
}

export const hasDesktopLayoutPerm = hasPermUrn

export function desktopPermsReady(): boolean {
  return permsLoaded
}

export function subscribeWidgetCatalog(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notify() {
  listeners.forEach((fn) => fn())
}

export function getRemoteCatalog(): CatalogWidget[] | null {
  return catalog
}

export function getRemoteLayout(): CatalogLayout | null {
  return layout
}

/** 把服务端定义还原成内部 id；只有成功取到目录时才调用 */
export function catalogWidgets(): CatalogWidget[] {
  return catalog ?? []
}

/** 把一个内部 id 拆回来源 + 编码，供注册/布局回写使用 */
export function keyParts(id: string) {
  return splitKey(id)
}

function url(path: string) {
  return `${API_BASE}${path}`
}

async function getEnvelope<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(url(path), {
      credentials: 'include',
      headers: { Accept: 'application/json', 'X-User-Id': getOperatorId() },
    })
    if (!res.ok) return null
    const payload = (await res.json()) as { result?: number | string; extra?: T } | null
    if (!payload || (payload.result !== 1 && payload.result !== '1')) return null
    return payload.extra ?? null
  } catch {
    // 后端不可达：保留内置定义与本地布局，不让桌面卡在 loading
    return null
  }
}

function normalizeWidget(raw: Record<string, unknown>): CatalogWidget | null {
  if (typeof raw.code !== 'string' || typeof raw.source !== 'string') return null
  const sizes = Array.isArray(raw.sizes) ? raw.sizes.filter((s): s is WidgetSize => typeof s === 'string' && ['small', 'medium', 'large', 'xl'].includes(s)) : []
  return {
    id: widgetKey(raw.source, raw.code),
    source: raw.source,
    code: raw.code,
    name: typeof raw.name === 'string' ? raw.name : raw.code,
    description: typeof raw.description === 'string' ? raw.description : '',
    category: typeof raw.category === 'string' ? raw.category : '其它',
    renderType: (['builtin', 'iframe', 'data', 'placeholder'].includes(String(raw.renderType))
      ? raw.renderType
      : 'placeholder') as RenderType,
    renderTarget: typeof raw.renderTarget === 'string' ? raw.renderTarget : null,
    defaultSize: (['small', 'medium', 'large', 'xl'].includes(String(raw.defaultSize))
      ? raw.defaultSize
      : 'small') as WidgetSize,
    sizes: sizes.length ? sizes : ['small'],
    sortOrder: Number(raw.sortOrder) || 0,
    enabled: raw.enabled !== false,
  }
}

function normalizeLayout(raw: Record<string, unknown>): CatalogLayout | null {
  if (!Array.isArray(raw.items)) return null
  const items: CatalogLayoutItem[] = []
  for (const entry of raw.items) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    if (typeof row.code !== 'string' || typeof row.size !== 'string') continue
    const source = typeof row.source === 'string' ? row.source : 'uiam'
    if (!['small', 'medium', 'large', 'xl'].includes(row.size)) continue
    const x = Number(row.x)
    const y = Number(row.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    items.push({ source, code: row.code, size: row.size as WidgetSize, x, y })
  }
  return {
    source: raw.source === 'user' || raw.source === 'role' ? raw.source : 'default',
    roleId: String(raw.roleId ?? '0'),
    roleName: typeof raw.roleName === 'string' ? raw.roleName : null,
    name: typeof raw.name === 'string' ? raw.name : '桌面布局',
    version: Number(raw.version) || 1,
    items,
  }
}

/** 启动时拉一次权限、目录与生效布局；三者独立失败，不阻塞彼此 */
export async function initWidgetCatalog(): Promise<void> {
  const [, widgets, currentLayout] = await Promise.all([
    loadDesktopPerms(),
    getEnvelope<unknown[]>('/uiam/widgets'),
    getEnvelope<Record<string, unknown>>('/uiam/widgets/layout'),
  ])
  if (Array.isArray(widgets)) {
    const next = widgets
      .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
      .map(normalizeWidget)
      .filter((row): row is CatalogWidget => !!row)
    if (next.length) catalog = next
  }
  if (currentLayout) layout = normalizeLayout(currentLayout)
  notify()
}

/** 桌面布局专用角色选项；失败抛错，由编辑栏显示重试，而不是误报“没有角色”。 */
export async function fetchRoleOptions(): Promise<RoleOption[]> {
  let res: Response
  try {
    res = await fetch(`${ADM_API_BASE}/adm/role/options/desktop-layout`, {
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...authHeaders(),
        'X-User-Id': getOperatorId(),
      },
    })
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : '读取角色选项失败', 0)
  }
  const body = (await res.json().catch(() => null)) as {
    result?: number | string
    msg?: string
    detail?: string
    extra?: unknown
  } | null
  if (!res.ok || !body || (body.result !== 1 && body.result !== '1')) {
    throw new ApiError(body?.msg || `读取角色选项失败（HTTP ${res.status}）`, res.status, body?.detail)
  }
  if (!Array.isArray(body.extra)) return []
  return body.extra.flatMap((row): RoleOption[] => {
    if (!row || typeof row !== 'object') return []
    const r = row as Record<string, unknown>
    if ((typeof r.id !== 'string' && typeof r.id !== 'number') || typeof r.name !== 'string') return []
    return [{
      id: String(r.id),
      name: r.name,
      sortOrder: typeof r.sortOrder === 'number' ? r.sortOrder : undefined,
    }]
  })
}

/** 读指定 roleId 的原始布局（编辑用，不吃个人偏好与角色优先级）；没配过返回 null。 */
export async function fetchManagedLayout(roleId: string): Promise<CatalogLayout | null> {
  let res: Response
  try {
    res = await fetch(url(`/uiam/widgets/layout/manage?roleId=${encodeURIComponent(roleId)}`), {
      credentials: 'include',
      headers: { Accept: 'application/json', 'X-User-Id': getOperatorId() },
    })
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : '读取布局失败', 0)
  }
  const body = (await res.json().catch(() => null)) as {
    result?: number | string
    msg?: string
    detail?: string
    extra?: Record<string, unknown> | null
  } | null
  if (!res.ok || !body || (body.result !== 1 && body.result !== '1')) {
    throw new ApiError(body?.msg || `读取布局失败（HTTP ${res.status}）`, res.status, body?.detail)
  }
  return body.extra ? normalizeLayout(body.extra) : null
}

/** 保存默认/角色布局；抛错交给调用方提示，不在这里吞掉 */
export async function saveManagedLayout(payload: ManagedLayoutPayload): Promise<void> {
  const res = await fetch(url('/uiam/widgets/layout'), {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-User-Id': getOperatorId() },
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  let payloadBody: { result?: number | string; msg?: string } | undefined
  if (text) {
    try {
      payloadBody = JSON.parse(text)
    } catch {
      // 非 JSON 响应：用 HTTP 状态兜底
    }
  }
  if (!res.ok || (payloadBody && payloadBody.result !== 1 && payloadBody.result !== '1')) {
    throw new Error(payloadBody?.msg || `保存布局失败（HTTP ${res.status}）`)
  }
}
