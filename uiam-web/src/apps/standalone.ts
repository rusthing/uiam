/**
 * 应用的「独立页面」：把窗口里的应用还原成它在浏览器里的地址。
 *
 * 窗口内跑的是 MemoryRouter（路径相对应用根，如 `/rules/7`），独立页却挂在
 * `/<app>-web/` 下，所以必须 base + 子路由拼一次；只开 base 会把用户从详情页
 * 丢回首页。`path` 还没回报时用 meta 的 route 兜底；两者都没有就开 base。
 *
 * 没有 url 的应用（四个内置面板）返回 null —— 它们没有独立页面可开。
 *
 * 这里独立成一个模块而不是留在 `Window.tsx` 里，是因为入口有两个：窗口标题栏
 * 的按钮和图标右键菜单（Dock / 快捷应用）。两边必须拼出同一个地址，否则同一
 * 个应用从不同入口打开会落在不同路由上。
 */
import type { AppMeta } from './meta'

export function standaloneUrl(app: AppMeta, path?: string): string | null {
  if (!app.url) return null
  const sub = (path ?? app.route ?? '').replace(/^\/+/, '')
  try {
    const url = new URL(app.url, window.location.origin)
    const base = url.pathname.replace(/\/+$/, '')
    // 无子路由时保留 base 的尾斜杠：`/msg-web` 这类目录地址少了斜杠会被静态站
    // 先 301 一次，遇到网关前缀改写还可能落到 404
    url.pathname = sub ? `${base}/${sub}` : `${base}/`
    return url.toString()
  } catch {
    return app.url
  }
}

export type NewPageResult = 'opened' | 'unsupported' | 'blocked'

/**
 * 在新标签页打开应用。
 *
 * 不用 `window.open(href, '_blank', 'noopener')`：按规范带 `noopener` 时
 * `window.open` 一律返回 null，成功和「被拦截」就分不出来了——而这个区分很关键，
 * 拦截时不能把原来的窗口关掉，否则用户两头落空。改成打开后立刻切断 opener，
 * 这些地址都是同源子应用，那一瞬的空窗期没有安全风险。
 */
export function openInNewPage(app: AppMeta, path?: string): NewPageResult {
  const href = standaloneUrl(app, path)
  if (!href) return 'unsupported'
  const w = window.open(href, '_blank')
  if (!w) return 'blocked'
  try {
    w.opener = null
  } catch {
    // 跨源时不可写；这里的目标地址全是同源，忽略即可
  }
  return 'opened'
}