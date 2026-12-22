/**
 * 应用图标右键菜单：Dock 图标与「快捷应用」卡片共用同一份。
 *
 * ## 为什么两个入口共用一个组件
 *
 * 菜单项的真值取决于「这个应用现在是什么状态」——开着没开着、在不在固定栏、
 * 有没有独立地址——而不是「在哪被右击」。分两份实现只会让同一个应用在 Dock 和
 * 卡片上给出不一样的动作。
 *
 * ## 和 macOS Dock 菜单的取舍
 *
 * 保留：打开 / 切换到前台、在新页面打开、在 Dock 中保留、关闭窗口、应用信息。
 * 去掉：
 * - 「退出」——浏览器里没有进程可退，能做的只是关窗，已经由「关闭窗口」表达；
 * - 「在登录时打开」——登录项是系统能力，这套壳没有；
 * - 「选项 ▸」子菜单——只有一条子项时，二级菜单只是多一次移动和点击。
 *
 * 「在新页面打开」对应 macOS 的「在新窗口打开」：只有应用有独立地址（不是
 * external 这种本来就在新标签页跑的模式）才给，否则它和「打开」是同一个动作。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '../components/ui'
import { useToast } from '../components/Toast'
import { copyText } from '../lib/clipboard'
import { useReleaseClickGuard } from '../lib/useLongPress'
import { useShell } from '../shell/state'
import { AppTile } from './AppTile'
import { APP_MAP, clientTypeLabel } from './meta'
import type { AppMode } from './runtime'
import { openInNewPage } from './standalone'

const MODE_LABELS: Record<AppMode, string> = {
  internal: '内置面板',
  iframe: '站内 iframe',
  federation: '联邦模块',
  external: '新标签页',
  sandbox: '沙箱 iframe',
  webcomponent: 'Web Component',
  pending: '未接入',
}

export interface AppMenuAnchor {
  id: string
  /** 视口坐标（clientX / clientY）；菜单在 portal 里用 position: fixed 定位 */
  x: number
  y: number
  /** 触屏长按打开：松手那一下还压在刚弹出来的菜单项上，要挡掉 */
  fromTouch?: boolean
}

function AppMenuPanel({
  anchor,
  onClose,
  onInfo,
}: {
  anchor: AppMenuAnchor
  onClose: () => void
  onInfo: (id: string) => void
}) {
  const shell = useShell()
  const toast = useToast()
  const ref = useRef<HTMLDivElement>(null)
  /** 量完尺寸才落位：贴边时要翻到指针左/上方，先按原坐标画会闪一下 */
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const left = Math.max(8, Math.min(anchor.x, window.innerWidth - r.width - 8))
    const top =
      anchor.y + r.height + 8 > window.innerHeight
        ? Math.max(8, anchor.y - r.height - 6)
        : anchor.y
    setPos({ left, top })
  }, [anchor])

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 菜单是最上面一层：Esc 只关它，不要顺带把桌面编辑态 / 启动台也关掉
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  /**
   * 长按弹出来的菜单压在指头底下：松手补发的 click 会直接点中第一项。
   * 挡法与取舍见 `useReleaseClickGuard`。
   */
  useReleaseClickGuard(Boolean(anchor.fromTouch))

  const app = APP_MAP[anchor.id]
  if (!app) return null

  const win = shell.wins.find((w) => w.id === anchor.id)
  const running = Boolean(win)
  /** 窗口收进 Dock（最小化）时，「隐藏」要变成「显示」 */
  const hidden = Boolean(win?.min)
  const pinned = shell.pinned.includes(anchor.id)
  /** external 模式的「打开」本来就是开新标签页，再给一条就是重复动作 */
  const canFloat = Boolean(app.url) && app.mode !== 'external'

  /** 先执行再收菜单：window.open 必须在这一次点击的手势里同步发生 */
  const act = (fn: () => void) => () => {
    fn()
    onClose()
  }

  return createPortal(
    <div
      ref={ref}
      className="ctx show"
      role="menu"
      aria-label={`${app.name}菜单`}
      style={{
        left: pos?.left ?? anchor.x,
        top: pos?.top ?? anchor.y,
        visibility: pos ? 'visible' : 'hidden',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button className="ctx-item" role="menuitem" onClick={act(() => shell.openApp(anchor.id))}>
        {running ? '切换到前台' : '打开'}
      </button>
      {canFloat && (
        <button
          className="ctx-item"
          role="menuitem"
          onClick={act(() => {
            // 从图标打开时带上窗口里最后停的路由，别把用户从详情页丢回首页
            const page = openInNewPage(app, shell.paths[anchor.id])
            if (page.result === 'unsupported') {
              toast.error('该应用没有可独立打开的地址')
              return
            }
            const reveal = () => {
              if (page.reveal() === 'blocked') {
                toast.error('浏览器拦截了新页面，请允许本站打开弹窗后再试')
                return false
              }
              return true
            }
            // 窗口开着就先演退场再开页；没开窗就直接放出来
            if (running) shell.ejectWin(anchor.id, reveal)
            else reveal()
          })}
        >
          在新页面打开
        </button>
      )}
      {running && (
        <>
          {/*
           * 和 macOS Dock 同一组：先「显示所有窗口」，再「隐藏 / 显示」。
           * 这里一个应用只有一扇窗，「显示所有窗口」实际就是把它还原并置顶；
           * 仍然保留这一条，是因为它在 macOS 的菜单里是固定位置，用户会下意识去找。
           */}
          <button
            className="ctx-item"
            role="menuitem"
            onClick={act(() => shell.showWin(anchor.id))}
          >
            显示所有窗口
          </button>
          <button
            className="ctx-item"
            role="menuitem"
            onClick={act(() => (hidden ? shell.showWin(anchor.id) : shell.minimizeWin(anchor.id)))}
          >
            {hidden ? '显示' : '隐藏'}
          </button>
        </>
      )}
      <div className="ctx-sep" />
      <button
        className="ctx-item"
        role="menuitem"
        onClick={act(() => shell.togglePin(anchor.id))}
      >
        {pinned ? '从 Dock 中移除' : '在 Dock 中保留'}
      </button>
      {running && (
        <button className="ctx-item" role="menuitem" onClick={act(() => shell.closeWin(anchor.id))}>
          关闭窗口
        </button>
      )}
      <div className="ctx-sep" />
      <button className="ctx-item" role="menuitem" onClick={() => onInfo(anchor.id)}>
        应用信息…
      </button>
    </div>,
    document.body,
  )
}

/**
 * 菜单外壳：没被叫起来时什么都不挂。
 *
 * 这不只是省一次渲染——Panel 里 `useShell()` 订阅的是 `wins / pinned / focusId`，
 * 空挂着就会让宿主（Dock、「快捷应用」卡片）跟着每次聚焦切窗、拖窗口重渲染一遍。
 * 快捷应用卡是 memo 过的桌面组件，不能为一条平时不出现的菜单破掉这一点。
 */
function AppContextMenu({
  anchor,
  onClose,
  onInfo,
}: {
  anchor: AppMenuAnchor | null
  onClose: () => void
  onInfo: (id: string) => void
}) {
  if (!anchor) return null
  return <AppMenuPanel anchor={anchor} onClose={onClose} onInfo={onInfo} />
}

/** 「显示简介」的等价物：把 adm 目录里下发给端上的字段原样摊开，不做措辞加工 */
function AppInfoDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast()
  const app = APP_MAP[id]

  const rows: Array<[string, string]> = app
    ? [
        ['编码', app.id],
        ['渲染方式', MODE_LABELS[app.mode ?? 'internal']],
        ['端类型', clientTypeLabel(app.clientType)],
        ['入口地址', app.url || '—（内置面板没有独立地址）'],
        ['来源', app.custom ? '个人快捷方式' : app.managed ? 'adm 应用目录' : '前端内置'],
      ]
    : []

  return (
    <Modal
      open={Boolean(app)}
      onClose={onClose}
      title="应用信息"
      width={480}
      footer={
        <>
          {app?.url && (
            <button
              className="btn"
              onClick={async () => {
                const ok = await copyText(app.url as string)
                if (ok) toast.success('已复制入口地址')
                else toast.error('复制失败，请手动选择地址')
              }}
            >
              复制入口地址
            </button>
          )}
          <button className="btn btn-primary" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {app && (
        <div className="app-info">
          <div className="app-info-head">
            <AppTile id={app.id} className="app-info-tile" />
            <div className="app-info-who">
              <b>{app.name}</b>
              <span>{app.desc}</span>
            </div>
          </div>
          <dl className="app-info-rows">
            {rows.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd title={v}>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </Modal>
  )
}

/**
 * 一套「菜单 + 简介」的挂载器：调用方只要在图标上 `onContextMenu={(e) => open(e, id)}`，
 * 再把 `node` 渲染出去。触屏没有右键的入口用 `openAt(id, x, y)`，菜单是同一份。
 */
export function useAppMenu() {
  const [anchor, setAnchor] = useState<AppMenuAnchor | null>(null)
  const [infoId, setInfoId] = useState<string | null>(null)

  /** 直接给坐标：触屏长按没有鼠标事件，只有手指落点 */
  const openAt = useCallback((id: string, x: number, y: number, fromTouch = false) => {
    if (!APP_MAP[id]) return
    setAnchor({ id, x, y, fromTouch })
  }, [])

  const open = useCallback(
    (e: ReactMouseEvent, id: string) => {
      e.preventDefault()
      // 图标在卡片 / Dock 里：拦住冒泡，别让「右击桌面」那套逻辑顺手打开小组件中心
      e.stopPropagation()
      openAt(id, e.clientX, e.clientY)
    },
    [openAt],
  )

  const close = useCallback(() => setAnchor(null), [])

  const node = (
    <>
      <AppContextMenu
        anchor={anchor}
        onClose={close}
        onInfo={(id) => {
          setAnchor(null)
          setInfoId(id)
        }}
      />
      {/* 只在真的要看简介时才挂：Modal 自己带一整套焦点 / 滚动锁的 effect */}
      {infoId !== null && <AppInfoDialog id={infoId} onClose={() => setInfoId(null)} />}
    </>
  )

  return { open, openAt, close, node }
}