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
 * `reveal` 把目标地址真正装进新标签页。必须在窗口的退场动画结束后调用：
 * 先看到旧窗体演完退场，再看到新页面出现，顺序才是「从桌面搬出去」。
 */
export interface NewPageHandle {
  result: NewPageResult
  /** 只有 `result === 'opened'` 时有效；重复调用不会重复导航 */
  reveal: () => void
}

const noop = () => {}

/**
 * 在点击手势里同步占住一个标签页，但**先不导航**到目标地址。
 *
 * 浏览器只允许 `window.open` 在用户手势的同步调用栈里发生；等 240ms 的关窗动画
 * 演完再调一定会被拦。所以这里先开一个空白页（用户手势内），壳层演完退场后
 * 再调用 `reveal()` 把目标地址 `replace` 进去。视觉顺序是先关旧窗、再出新页，
 * 技术上又没有把 `window.open` 挪出手势。
 *
 * 关键一步：`window.open` 会把新标签页切到前台，而后台标签页的 CSS 动画和
 * 定时器会被浏览器节流——用户就会「先看到新页面、切回来旧窗还在、动画没了」。
 * 所以在同一个手势栈里马上把焦点拉回原页面，让退场动画在前台演完；等动画结束
 * 再由 `reveal()` 把新标签页切到前台。焦点请求可能被某些浏览器忽略，这是 UA
 * 行为，JS 无法强制，但至少在 Chromium 上同手势内的 `window.focus()` 是生效的。
 *
 * 不用 `window.open(href, '_blank', 'noopener')`：按规范带 `noopener` 时
 * `window.open` 一律返回 null，成功和「被拦截」就分不出来了——而这个区分很关键，
 * 拦截时不能把原来的窗口关掉，否则用户两头落空。改成在 `reveal` 里再切断
 * opener，这些地址都是同源子应用，那一瞬的空窗期没有安全风险。
 */
export function openInNewPage(app: AppMeta, path?: string): NewPageHandle {
  const href = standaloneUrl(app, path)
  if (!href) return { result: 'unsupported', reveal: noop }
  const w = window.open('', '_blank')
  if (!w) return { result: 'blocked', reveal: noop }
  // 浏览器默认会把新标签页切到前台；立刻拉回当前页，退场动画才不会在后台被节流
  try {
    w.blur()
  } catch {
    // 某些浏览器不支持 blur 新标签页，忽略即可
  }
  try {
    window.focus()
  } catch {
    // focus 只是请求，浏览器可以忽略；不能让它影响后续流程
  }
  // Chromium 上紧跟一帧再请求一次更稳；页面若在后台 rAF 不会跑，也无害
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      try {
        window.focus()
      } catch {
        // 同上
      }
    })
  }
  // 空白页只待 200ms 左右，标一下来源，免得用户以为点出了个空标签
  try {
    w.document.title = '正在打开…'
    if (w.document.body) w.document.body.textContent = app.name
  } catch {
    // 某些浏览器不给写 about:blank 的 document；不影响后面的导航
  }
  let revealed = false
  return {
    result: 'opened',
    reveal: () => {
      if (revealed) return
      revealed = true
      try {
        if (w.closed) return
        w.location.replace(href)
        // 动画结束后才把新页面切到前台；放在导航之后，用户看到的是「旧窗没了 → 新页出现」
        try {
          w.focus()
        } catch {
          // 用户可能已经切走，忽略即可
        }
        try {
          w.opener = null
        } catch {
          // 跨源时不可写；这里的目标地址全是同源，忽略即可
        }
      } catch {
        // 用户已经关掉了那个标签页，或者页面被导航走了，就什么都不做
      }
    },
  }
}