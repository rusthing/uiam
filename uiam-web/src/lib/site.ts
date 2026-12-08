/**
 * 全局站点身份：顶部图标、标题、登录页与 favicon 共用同一份配置。
 *
 * 优先级：
 *   1. `uiam_option` 的 site_title / site_icon（全局，所有用户一致）
 *   2. 构建期 `VITE_SITE_NAME` / `VITE_SITE_ICON`（部署兜底）
 *   3. 代码内置默认值
 *
 * 数据库缺行、空值或公开接口暂不可用时保留构建默认值。这里不再读写
 * `uiam-site` 个人偏好：某个用户的浏览器选择不能改变登录页和其他用户的站点。
 *
 * `icon` 可以是内置预设 id、图片 URL，也可以是 OSS 规范预览路径
 * `/oss/file/preview/{refid}.{ext}`。
 */
import { useSyncExternalStore } from 'react'
import { API_BASE } from './api'
import type { SiteConfig, SiteConfigRemote } from './types'

export type { SiteConfig } from './types'

/** 内置图标。刻意不放任何厂商 logo——这是站点自己的图标 */
export const SITE_ICONS: Record<string, { label: string; path: string }> = {
  gateway: {
    label: '网关',
    path: 'M12 2.8 3.6 6.4v5.1c0 5 3.5 8.4 8.4 9.7 4.9-1.3 8.4-4.7 8.4-9.7V6.4L12 2.8Zm0 3.1 5.6 2.3v3.3c0 3.5-2.3 6-5.6 7.1-3.3-1.1-5.6-3.6-5.6-7.1V8.2L12 5.9Zm-2.8 5.3h5.6v1.7H9.2v-1.7Z',
  },
  grid: {
    label: '网格',
    path: 'M3.6 3.6h6.6v6.6H3.6V3.6Zm10.2 0h6.6v6.6h-6.6V3.6ZM3.6 13.8h6.6v6.6H3.6v-6.6Zm10.2 0h6.6v6.6h-6.6v-6.6Z',
  },
  pulse: {
    label: '脉冲',
    path: 'M2.4 12.6h4.1l2.3-6.4 3.1 11.1 2.4-6.1h7.3v1.9h-6l-3.4 8.5-3-10.9-1.6 4.4H2.4v-2.5Z',
  },
  layers: {
    label: '层叠',
    path: 'M12 3.2 2.9 7.6 12 12l9.1-4.4L12 3.2Zm-9.1 8.3 9.1 4.4 9.1-4.4v2.1L12 18l-9.1-4.4v-2.1Zm0 4.4 9.1 4.4 9.1-4.4v2L12 22l-9.1-4.4v-2Z',
  },
}

const DEFAULT: SiteConfig = {
  name: import.meta.env.VITE_SITE_NAME?.trim() || '统一身份认证平台',
  icon: import.meta.env.VITE_SITE_ICON?.trim() || 'gateway',
}

function normalize(value: unknown): SiteConfig {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<SiteConfig>
  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : DEFAULT.name,
    icon: typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon.trim() : DEFAULT.icon,
  }
}

const listeners = new Set<() => void>()

let current: SiteConfig = { ...DEFAULT }
let requestSeq = 0

function isOssIcon(icon: string): boolean {
  return (
    icon.startsWith('/oss/file/preview/') ||
    icon.startsWith('/oss-rs-svr/oss/file/preview/') ||
    icon.startsWith('/oss-svr/oss/file/preview/')
  )
}

function faviconHref(config: SiteConfig): string {
  const preset = SITE_ICONS[config.icon]
  if (preset) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="%230a84ff"/><path d="${preset.path}" fill="white"/></svg>`
    return `data:image/svg+xml,${svg}`
  }
  // 已保存的 OSS 图标走 uiam 公开出口，未登录的登录页与 favicon 也能读取。
  if (isOssIcon(config.icon)) return `${API_BASE}/uiam/site/icon`
  return config.icon
}

function applyDom(config: SiteConfig) {
  if (typeof document === 'undefined') return
  document.title = config.name
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'icon'
    document.head.appendChild(link)
  }
  link.href = faviconHref(config)
}

function applyConfig(next: SiteConfig) {
  current = normalize(next)
  applyDom(current)
  listeners.forEach((fn) => fn())
}

/** 首屏先用构建默认值，再异步以数据库中的全局配置覆盖。 */
export function initSite(): SiteConfig {
  applyDom(current)
  void refreshSiteConfig()
  return current
}

/** 从 uiam-svr 拉取公开的全局站点配置；失败时保留当前兜底值。 */
export async function refreshSiteConfig(): Promise<void> {
  const seq = ++requestSeq
  try {
    const res = await fetch(`${API_BASE}/uiam/site/public`, {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return
    const payload = (await res.json()) as {
      result?: number
      extra?: SiteConfigRemote | null
    }
    if (payload.result !== 1 || !payload.extra || seq !== requestSeq) return
    applyConfig(normalize(payload.extra))
  } catch {
    // 后端尚未升级或网络不可用时，站点仍按构建默认值渲染，不阻塞桌面。
  }
}

export function getSiteConfig(): SiteConfig {
  return current
}

/** 保存成功后由设置页调用；null 项回退到部署/内置默认值。 */
export function applyRemoteSiteConfig(next: unknown): SiteConfig {
  requestSeq += 1
  applyConfig(normalize(next))
  return current
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useSiteConfig(): SiteConfig {
  return useSyncExternalStore(subscribe, getSiteConfig, getSiteConfig)
}

/** 图标渲染用：预设返回 SVG path，自定义 URL 返回 null（由调用方渲染 img）。 */
export function siteIconPath(icon: string): string | null {
  return SITE_ICONS[icon]?.path ?? null
}

/**
 * 页面上如何显示一个图标值。
 *
 * `draft` 用于设置页尚未保存的新上传图片：此时 `/uiam/site/icon` 仍指向旧图，
 * 所以草稿必须直接请求 OSS；已保存的站点图标统一走 uiam 公开代理。
 */
export function siteIconSrc(icon: string, draft = false, ossBase = ''): string {
  if (!isOssIcon(icon)) return icon
  const canonical = icon
    .replace(/^\/oss-rs-svr/, '')
    .replace(/^\/oss-svr/, '')
  return draft ? `${ossBase}${canonical}` : `${API_BASE}/uiam/site/icon`
}
