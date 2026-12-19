/**
 * iframe 适配器：把外部控制台当成窗口里的一个文档。
 *
 * 这里的职责只有四件事：拼 URL、收发桥接消息、把子应用回报的标题写到窗口标题栏、
 * 把通知转发到宿主 Toast。业务数据一律不碰，避免宿主变成第二个网关。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useToast } from '../../components/Toast'
import { verifyAndLock } from '../../lib/session-lock'
import { currentTheme, subscribeTheme } from '../../lib/theme'
import { onWindowNav, recordRoute } from '../../shell/navigation'
import { onWindowRefresh } from '../../shell/refresh'
import { useShellActions } from '../../shell/state'
import { envelope, isBridgeEnvelope, type HostMsgType } from '../bridge'
import { AppAuthRecovery } from '../AppAuthRecovery'
import type { AppMeta } from '../meta'
import { capsOf } from '../runtime'

/** 默认走同源前缀；需要跨机器联调时用 VITE_XXX_WEB_URL 覆盖 */
function buildUrl(app: AppMeta): string {
  const base = app.url ?? `/${app.id}/`
  let url: URL
  try {
    url = new URL(base, window.location.origin)
  } catch {
    return '/'
  }
  url.searchParams.set('embed', '1')
  url.searchParams.set('app', app.id)
  if (app.route) url.searchParams.set('route', app.route)
  return url.toString()
}

export function IframeApp({ app }: { app: AppMeta }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const toast = useToast()
  const { setWinTitle, setWinPath } = useShellActions()
  const theme = useSyncExternalStore(subscribeTheme, currentTheme)
  const caps = useMemo(() => capsOf(app), [app])
  const src = useMemo(() => buildUrl(app), [app])
  const targetOrigin = useMemo(() => {
    try {
      return new URL(src).origin
    } catch {
      return window.location.origin
    }
  }, [src])

  const post = useCallback(
    (type: HostMsgType, payload?: Record<string, unknown>) => {
      const win = ref.current?.contentWindow
      if (!win) return
      win.postMessage(envelope(app.id, type, payload), targetOrigin)
    },
    [app.id, targetOrigin],
  )

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== targetOrigin) return
      if (!ref.current || event.source !== ref.current.contentWindow) return
      const msg = event.data
      if (!isBridgeEnvelope(msg) || msg.appId !== app.id) return

      switch (msg.type) {
        case 'ready':
          if (caps.theme) post('init', { theme: currentTheme(), route: app.route ?? null })
          break
        case 'title': {
          const title = msg.payload?.title
          if (caps.title && typeof title === 'string' && title) setWinTitle(app.id, title)
          break
        }
        case 'notify': {
          if (!caps.toast) break
          const text = msg.payload?.text
          if (typeof text !== 'string' || !text) break
          const level = msg.payload?.level
          if (level === 'success') toast.success(text)
          else if (level === 'error') toast.error(text)
          else toast.info(text)
          break
        }
        case 'session-expired':
          // 子应用只知道自己那次请求被拒，不足以判定宿主会话已死（它的令牌可能
          // 是自己的另一套）。先问网关的 TTL 探针复核，确认没了才锁整个桌面，
          // 而不是让这个窗口把自己的登录页画在窗体内。
          void verifyAndLock(`子应用 ${app.id} 报告会话失效`)
          break
        case 'app-auth-required': {
          const reason = msg.payload?.reason
          const readPath = (key: string) => {
            const value = msg.payload?.[key]
            return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
              ? value
              : undefined
          }
          setAuthFailure({
            reason: typeof reason === 'string' && reason ? reason : undefined,
            refreshUrl: readPath('refreshUrl'),
            sharedUrl: readPath('sharedUrl'),
          })
          break
        }
        case 'route': {
          // 子应用的路由同时喂给标题栏的「在新页面打开」和前进 / 后退历史
          const path = msg.payload?.path
          if (caps.route && typeof path === 'string' && path) {
            setWinPath(app.id, path)
            recordRoute(app.id, path)
          }
          break
        }
        default:
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [app.id, app.route, caps, post, setWinPath, setWinTitle, targetOrigin, toast])

  useEffect(() => {
    if (caps.theme) post('theme', { theme })
  }, [caps.theme, post, theme])

  /**
   * 标题栏右上角的刷新。
   *
   * 走改 key 重挂 iframe，而不是给子应用发 `refresh` 消息：桥接协议里的
   * `refresh` 要子应用自己实现，没实现就变成「按了没反应」的按钮。重载文档是
   * 浏览器的既有语义，任何站内页面都成立；代价是子应用会回到首页，和 F5 一样。
   */
  const [reloadKey, setReloadKey] = useState(0)
  const [authFailure, setAuthFailure] = useState<{
    reason?: string
    refreshUrl?: string
    sharedUrl?: string
  } | null>(null)
  const authError = authFailure?.reason ?? null
  const retry = useCallback(() => {
    setAuthFailure(null)
    setReloadKey((value) => value + 1)
  }, [])
  useEffect(
    () =>
      onWindowRefresh(app.id, () => {
        setAuthFailure(null)
        setReloadKey((value) => value + 1)
      }),
    [app.id],
  )

  /**
   * 标题栏的前进 / 后退。走 iframe 自己的 history：子应用是完整文档，浏览器原本
   * 就替它记好了历史；宿主只把指针挪过去，随后子应用回报的 route 会被历史存储
   * 消费掉，不会把栈撑长。
   */
  useEffect(
    () =>
      onWindowNav(app.id, (dir, path) => {
        const frame = ref.current?.contentWindow
        if (!frame) return
        // 深链目标是宿主算出来的绝对路径，iframe 里直接换页；前进 / 后退仍走它自己的历史
        if (dir === 'goto') frame.location.assign(path)
        else frame.history.go(dir === 'back' ? -1 : 1)
      }),
    [app.id],
  )

  return (
    <div className="embed-host">
      <iframe
        key={reloadKey}
        ref={ref}
        className="embed-frame"
        src={src}
        title={app.name}
        referrerPolicy="same-origin"
        onLoad={() => {
          if (caps.theme) post('init', { theme: currentTheme(), route: app.route ?? null })
        }}
      />
      {authFailure !== null && (
        <AppAuthRecovery
          app={app}
          reason={authError || undefined}
          refreshUrl={authFailure.refreshUrl}
          sharedUrl={authFailure.sharedUrl}
          onRetry={retry}
          onClose={() => setAuthFailure(null)}
        />
      )}
    </div>
  )
}
