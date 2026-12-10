/**
 * 个人快捷方式：运行期挂到桌面上、存在偏好 `uiam-apps` 里的应用。
 *
 * **这不是应用定义。** 应用定义归 adm（`adm_app` + 应用目录），这里只回答
 * 「我这个人在自己的桌面上多放几个入口」——换个人登录就看不到，换台机器
 * 靠偏好同步跟过来。
 *
 * 个人快捷方式不是 adm 授权：它只是给自己开一个地址，不会获得角色权限，
 * 也绕不过网关的接口鉴权。
 *
 * 因此有两条边界：
 * 1. 只允许 `iframe` / `external`：federation 的远程模块由 `vite.config` 的
 *    `remotes` 在**构建期**登记，运行期拿不到新的 remoteEntry，硬接等于把任意 JS
 *    拉进宿主渲染树。这里守住的边界是「一个地址 + 一种打开方式」。
 * 2. 不能占用目录或内置应用的编码：`id` 一律带 `custom-` 前缀，且合并时被
 *    adm 下发的 code 覆盖掉（见 `meta.ts` 的 `rebuild`）。
 *
 * 数据跟着偏好一起走：本机 localStorage 立即生效，远端可用时按用户同步
 * （`uiam_user_pref`，key `uiam-apps`）。读进来先归一化，脏数据 / 越权地址直接丢。
 */
import { useSyncExternalStore } from 'react'
import { readPref, subscribePrefs, writePref } from '../lib/preferences'
import { APPS, applyCustomApps, gradientOf, type AppMeta } from './meta'

const KEY = 'uiam-apps'

/** 一个人最多挂几个快捷方式：够用，也不至于把启动台塞满 */
export const MAX_CUSTOM_APPS = 24

export type CustomMode = 'iframe' | 'external'

/** 表单草稿；`id` 为空表示新增，有值表示编辑 */
export interface CustomAppDraft {
  id?: string
  name: string
  desc: string
  mode: CustomMode
  url: string
  route: string
  icon: string
  color?: string
}

export type SaveResult = { ok: true; app: AppMeta } | { ok: false; error: string }

/** 快捷方式 id 的形状；带 `custom-` 前缀是它和真实应用编码的分界线 */
const ID_RE = /^custom-[a-z0-9-]{1,40}$/

function isHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

function colorsOf(name: string, color?: string): [string, string] {
  if (isHex(color)) {
    // 用户只挑一个色：起点提亮、终点压暗，和内置磁贴的「上亮下暗」一致
    return [color, shade(color, -0.35)]
  }
  // 与目录里新应用同一套兜底配色：同一个名字永远同一个颜色
  return gradientOf(name)
}

function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const next = amount < 0 ? v * (1 + amount) : v + (255 - v) * amount
    return Math.max(0, Math.min(255, Math.round(next)))
  })
  return `#${ch.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/**
 * 地址校验：只认同源相对路径和 http(s)。
 *
 * `javascript:` / `data:` / `file:` 一律拒——自定义应用是「把地址塞进 iframe 或新标签页」，
 * 这几种协议不是页面地址，放进去等于给自己开一个脚本执行口。
 */
function checkUrl(raw: string, mode: CustomMode): { value?: string; error?: string } {
  const url = raw.trim()
  if (!url) return { error: '请填写应用地址' }
  if (/^(javascript|data|vbscript|file|about):/i.test(url)) {
    return { error: '只支持 http(s) 地址或 / 开头的站内路径' }
  }
  if (url.startsWith('/')) {
    if (url.startsWith('//')) return { error: '站内路径不能以 // 开头' }
    if (mode === 'external') return { error: '新标签页应用要填完整地址（http(s)://…）' }
    return { value: url }
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { error: '只支持 http(s) 地址' }
    }
    return { value: parsed.toString() }
  } catch {
    return { error: '地址格式不对，示例：https://example.com/console' }
  }
}

function checkIcon(raw: string): { value?: string; error?: string } {
  const icon = raw.trim()
  if (!icon) return { value: '' }
  if (/^(javascript|data|vbscript|file|about):/i.test(icon)) {
    return { error: '图标只支持图片地址或站内路径' }
  }
  if (icon.startsWith('/') || /^https?:\/\//i.test(icon)) {
    return { value: icon.length > 2048 ? icon.slice(0, 2048) : icon }
  }
  return { error: '图标地址要以 http(s):// 或 / 开头' }
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback
}

/** 名字 → id：非 ASCII 名字（中文）拿不到 slug，退回 `app`，靠后缀去重 */
function makeId(name: string, taken: Set<string>): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20)
  const base = `custom-${slug || 'app'}`
  let id = base
  let n = 2
  while (taken.has(id)) {
    id = `${base}-${n}`
    n += 1
  }
  return id
}

/**
 * 归一化：来自 localStorage / 远端的都是不可信数据。
 *
 * 非法项直接丢（返回空数组也不报错），不因为一条坏记录把整个自定义列表清空。
 */
function normalize(raw: unknown): AppMeta[] {
  if (!Array.isArray(raw)) return []
  // 真实应用的编码（内置 + 目录）不能被快捷方式占用：那是应用定义，不是偏好
  const taken = new Set(APPS.map((a) => a.id))
  const out: AppMeta[] = []
  for (const item of raw.slice(0, MAX_CUSTOM_APPS)) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 24) : ''
    if (!name) continue
    const mode: CustomMode = o.mode === 'external' ? 'external' : 'iframe'
    const url = checkUrl(typeof o.url === 'string' ? o.url : '', mode)
    if (url.error || !url.value) continue
    const icon = checkIcon(typeof o.icon === 'string' ? o.icon : '')
    if (icon.error) continue
    const route = typeof o.route === 'string' ? o.route.trim() : ''
    // 颜色：存过就原样用（别每次读回来都按 c1 重算一遍，否则颜色会越漂越深）
    const [c1, c2] = isHex(o.c1)
      ? [o.c1, isHex(o.c2) ? o.c2 : shade(o.c1, -0.35)]
      : colorsOf(name)
    let id = typeof o.id === 'string' && ID_RE.test(o.id) ? o.id : ''
    if (!id || taken.has(id)) id = makeId(name, taken)
    taken.add(id)
    out.push({
      id,
      name,
      desc: typeof o.desc === 'string' ? o.desc.trim().slice(0, 60) : '',
      c1,
      c2,
      w: clamp(o.w, 480, 1920, 1100),
      h: clamp(o.h, 360, 1200, 720),
      mode,
      url: url.value,
      route: route.startsWith('/') ? route : '',
      icon: icon.value || undefined,
      custom: true,
    })
  }
  return out
}

let apps: AppMeta[] = normalize(readPref<unknown>(KEY, []))
applyCustomApps(apps)

const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((fn) => fn())
}

function commit(next: AppMeta[]) {
  apps = next
  // 先让同步查表能立刻看到新应用，再落盘（writePref 会广播，订阅者要读到新表）
  applyCustomApps(next)
  writePref(KEY, next)
  emit()
}

/** 构建 AppMeta 并校验；新增和编辑共用一套规则 */
function build(draft: CustomAppDraft): SaveResult {
  const name = draft.name.trim()
  if (!name) return { ok: false, error: '请填写应用名称' }
  if (name.length > 24) return { ok: false, error: '应用名称最多 24 个字' }
  const url = checkUrl(draft.url, draft.mode)
  if (url.error || !url.value) return { ok: false, error: url.error ?? '地址不合法' }
  const icon = checkIcon(draft.icon)
  if (icon.error) return { ok: false, error: icon.error }
  const route = draft.route.trim()
  if (route && !route.startsWith('/')) return { ok: false, error: '初始路由要以 / 开头' }
  const [c1, c2] = colorsOf(name, draft.color)
  const base: AppMeta = {
    id: draft.id ?? '',
    name,
    desc: draft.desc.trim().slice(0, 60),
    c1,
    c2,
    w: 1100,
    h: 720,
    mode: draft.mode,
    url: url.value,
    route: draft.mode === 'iframe' ? route : '',
    icon: icon.value || undefined,
    custom: true,
  }
  return { ok: true, app: base }
}

/** 新增或更新（`draft.id` 有值即更新）。返回应用对象，方便调用方立刻固定到 Dock */
export function saveCustomApp(draft: CustomAppDraft): SaveResult {
  const built = build(draft)
  if (!built.ok) return built
  const editing = draft.id ? apps.find((a) => a.id === draft.id) : undefined
  if (draft.id && !editing) return { ok: false, error: '这个应用已经不存在了' }
  if (!editing && apps.length >= MAX_CUSTOM_APPS) {
    return { ok: false, error: `最多只能添加 ${MAX_CUSTOM_APPS} 个个人快捷方式` }
  }
  const app: AppMeta = editing
    ? // 改名字 / 地址不该顺手换配色：没有颜色选择器，编辑一律沿用原来的渐变
      { ...built.app, id: editing.id, c1: editing.c1, c2: editing.c2 }
    : { ...built.app, id: makeId(built.app.name, new Set([...APPS, ...apps].map((a) => a.id))) }
  const next = editing ? apps.map((a) => (a.id === editing.id ? app : a)) : [...apps, app]
  commit(next)
  return { ok: true, app }
}

export function removeCustomApp(id: string): void {
  if (!apps.some((a) => a.id === id)) return
  commit(apps.filter((a) => a.id !== id))
}

export function resetCustomApps(): void {
  commit([])
}

/** 表单回填用：把已存的应用转成草稿 */
export function toDraft(app: AppMeta): CustomAppDraft {
  return {
    id: app.id,
    name: app.name,
    desc: app.desc,
    mode: app.mode === 'external' ? 'external' : 'iframe',
    url: app.url ?? '',
    route: app.route ?? '',
    icon: app.icon ?? '',
    color: app.c1,
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getSnapshot = () => apps

export function useCustomApps(): AppMeta[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

// 远端 hydrate / 其它标签页改动：重读并归一化，值没变就不触发重渲染
subscribePrefs(() => {
  const next = normalize(readPref<unknown>(KEY, []))
  if (JSON.stringify(next) === JSON.stringify(apps)) return
  apps = next
  applyCustomApps(next)
  emit()
})
