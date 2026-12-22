/**
 * 应用的「独立页面」：把窗口里的应用还原成它在浏览器里的地址。
 *
 * 窗口内跑的是 MemoryRouter（路径相对应用根，如 `/rules/7`），独立页却挂在
 * `/<app>-web/` 下，所以必须 base + 子路由拼一次；只开 base 会把用户从详情页
 * 丢回首页。`path` 还没回报时用 meta 的 route 兜底；两者都没有就开 base。
 *
 * 没有 url 的应用（四个内置面板）返回 null —— 它们没有独立页面可开。
 * 入口本身就是文件（`.../web/index.html`）时不拼任何路径，见 `isFileBase`。
 *
 * 这里独立成一个模块而不是留在 `Window.tsx` 里，是因为入口有两个：窗口标题栏
 * 的按钮和图标右键菜单（Dock / 快捷应用）。两边必须拼出同一个地址，否则同一
 * 个应用从不同入口打开会落在不同路由上。
 */
import type { AppMeta } from './meta'

/**
 * base 的最后一段是「文件」而不是「目录」吗（`.../magic/web/index.html`）。
 *
 * 只看最后一段有没有点：`index.html`、`app.min.js` 是文件；`msg-web`、
 * `magic-api` 这类纯目录段没有点。目录名里带点的情况前端注册表里不存在，
 * 真出现了顶多是不补斜杠，比把文件补成目录强。
 */
function isFileBase(base: string): boolean {
  return base.slice(base.lastIndexOf('/') + 1).includes('.')
}

export function standaloneUrl(app: AppMeta, path?: string): string | null {
  if (!app.url) return null
  const sub = (path ?? app.route ?? '').replace(/^\/+/, '')
  try {
    const url = new URL(app.url, window.location.origin)
    const base = url.pathname.replace(/\/+$/, '')
    if (isFileBase(base)) {
      // 入口本身是一个文件（adm 里 homeUrl 直接配到 `.../web/index.html`，
      // magic-api 这类第三方控制台都是这样）：**不能再拼任何路径**。
      // 补尾斜杠会让浏览器请求 `index.html/`——服务器眼里那是另一个路径，
      // 静态站直接 404；子路由也没有路径空间可挂（这类页面不回报 route）。
      url.pathname = base
    } else if (sub) {
      url.pathname = `${base}/${sub}`
    } else {
      // 目录型 base 无子路由时保留尾斜杠：`/msg-web` 少了斜杠会被静态站先
      // 301 一次，遇到网关前缀改写还可能落到 404
      url.pathname = `${base}/`
    }
    return url.toString()
  } catch {
    return app.url
  }
}

export type NewPageResult = 'opened' | 'unsupported' | 'blocked'

/**
 * 一次「在新页面打开」的句柄。
 *
 * `reveal` 在旧窗退场动画结束后才真正打开新标签页：先看到旧窗演完退场，
 * 再看到新页面出现，顺序才是「从桌面搬出去」。
 */
export interface NewPageHandle {
  /** 只有 `unsupported`（没有独立地址）能提前判定；能否打开由 `reveal` 返回 */
  result: 'ready' | 'unsupported'
  /** 只有 `result === 'ready'` 时有效；重复调用不会开出第二个标签页 */
  reveal: () => NewPageResult
}

const noop: NewPageHandle['reveal'] = () => 'unsupported'

/**
 * 只声明意图，不碰标签页；真正的 `window.open` 交给动画结束后的 `reveal()`。
 *
 * 不能像之前那样在点击手势里先开空白页再 `blur()` / `window.focus()` 抢回焦点：
 * 实测 Chrome 打开新标签页的原页面会立刻 `document.hasFocus() === false`、
 * `visibilityState === 'hidden'`，而 `blur()` / `focus()` 完全抢不回来——旧窗的
 * CSS 动画和定时器全在后台被节流，用户看到的就是「新页面先出来、切回来旧窗还在、
 * 然后才消失，而且没动画」。
 *
 * 另一个前提也是错的：`window.open` 并不要求「同步调用栈」。浏览器给的是
 * transient user activation（Chrome 实测 240ms 后仍有效），240ms 动画结束后再
 * 调用不会被拦。所以直接在动画末尾开目标页，就能同时拿到正确顺序和前台动画。
 *
 * 不用 `window.open(href, '_blank', 'noopener')`：按规范带 `noopener` 时
 * `window.open` 一律返回 null，成功和「被拦截」就分不出来了——而这个区分很关键，
 * 拦截时调用方要把窗口还原，不能让用户两头落空。改成打开后再切断 opener，
 * 这些地址都是同源子应用，那一瞬的空窗期没有安全风险。
 */
export function openInNewPage(app: AppMeta, path?: string): NewPageHandle {
  const href = standaloneUrl(app, path)
  if (!href) return { result: 'unsupported', reveal: noop }
  let opened: NewPageResult | null = null
  return {
    result: 'ready',
    reveal: () => {
      if (opened) return opened
      const w = window.open(href, '_blank')
      if (!w) return (opened = 'blocked')
      try {
        w.opener = null
      } catch {
        // 跨源时不可写；这里的目标地址全是同源，忽略即可
      }
      return (opened = 'opened')
    },
  }
}