/**
 * Dock：启动台 + 固定栏 + 临时栏 + 回到桌面。
 *
 * 「固定」是用户的意图（右键可改，存 localStorage），「临时」是当前开着但没固定的
 * 应用，外加最近关掉还没被挤掉的那几个——关窗不等于从 Dock 上消失，但也不会无限
 * 堆积：临时栏最多留住 3 个已关闭的应用，第 4 个关掉时最早关的那个被挤出去。
 * 运行点（`.run`）沿用原型的两级语义：开着 = 小圆点，在最前面 = 长条；已经关掉、
 * 只是还留在栏里的项没有点，点它等于重新拉起。
 *
 * 「回到桌面」是系统动作，不是应用：放到最右边，用一条分隔线和应用区分开，
 * 位置固定，不参与固定栏的拖拽重排。
 */
import { useState } from 'react'
import { useAppMenu } from '../apps/AppMenu'
import { APP_MAP, useRegistryVersion } from '../apps/meta'
import { AppTile } from '../apps/AppTile'
import { PAPER_TONE, tileVars } from '../apps/AppIcon'
import { cx } from '../components/ui'
import { useLongPress } from '../lib/useLongPress'
import { useShell } from './state'

const LAUNCH_ICON = (
  <svg viewBox="0 0 24 24" fill="currentColor">
    <rect x="3" y="3" width="5.2" height="5.2" rx="1.5" />
    <rect x="9.4" y="3" width="5.2" height="5.2" rx="1.5" />
    <rect x="15.8" y="3" width="5.2" height="5.2" rx="1.5" />
    <rect x="3" y="9.4" width="5.2" height="5.2" rx="1.5" />
    <rect x="9.4" y="9.4" width="5.2" height="5.2" rx="1.5" />
    <rect x="15.8" y="9.4" width="5.2" height="5.2" rx="1.5" />
    <rect x="3" y="15.8" width="5.2" height="5.2" rx="1.5" />
    <rect x="9.4" y="15.8" width="5.2" height="5.2" rx="1.5" />
    <rect x="15.8" y="15.8" width="5.2" height="5.2" rx="1.5" />
  </svg>
)

const DESK_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="3" y="3.8" width="18" height="12.4" rx="2" />
    <rect x="8.8" y="11.4" width="6.4" height="2.4" rx="1.2" />
    <path d="M12 16.2v3.4M8.4 19.6h7.2" />
  </svg>
)


interface DockItemProps {
  id: string
  /** 固定栏下标；临时栏传 undefined，即不可拖、不参与重排 */
  pinIdx?: number
  dragId: string | null
  setDragId: (id: string | null) => void
  /** 打开应用菜单（右键 / 长按共用同一份），坐标是视口坐标 */
  onMenu: (id: string, x: number, y: number, fromTouch?: boolean) => void
}

/**
 * 一个 Dock 图标。抽成组件是因为长按要用 hook：`item()` 那种「渲染时现拼」的
 * 写法在循环里调 hook 不合法。
 *
 * 触屏没有右键，长按 500ms 弹同一份菜单；鼠标按住左键不动仍然是拖拽重排。
 */
function DockItem({ id, pinIdx, dragId, setDragId, onMenu }: DockItemProps) {
  const shell = useShell()
  const app = APP_MAP[id]
  const sortable = pinIdx !== undefined
  const running = shell.wins.some((w) => w.id === id)
  const active = shell.focusId === id && shell.wins.some((w) => w.id === id && !w.min)
  const press = useLongPress(({ clientX, clientY }) => onMenu(id, clientX, clientY, true))

  if (!app) return null

  return (
    <button
      className={cx(
        'dock-item',
        sortable && 'pinned',
        running && 'running',
        active && 'active',
        dragId === id && 'dragging',
      )}
      data-id={id}
      draggable={sortable}
      onClick={(e) => {
        // 长按已经弹过菜单：这次 click 是松手的副产物，别再顺手把应用打开
        if (press.consumeClick()) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        shell.openApp(id)
      }}
      {...press.handlers}
      onDragStart={(e) => {
        if (!sortable) return
        e.dataTransfer.effectAllowed = 'move'
        // Firefox 不写 data 就不会真正开始拖拽
        e.dataTransfer.setData('text/plain', id)
        setDragId(id)
      }}
      onDragEnter={() => {
        if (dragId && sortable && dragId !== id) shell.movePin(dragId, pinIdx)
      }}
      onDragOver={(e) => {
        if (dragId) e.preventDefault()
      }}
      onDragEnd={() => setDragId(null)}
      onDrop={(e) => {
        if (dragId) e.preventDefault()
        setDragId(null)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        // 冒泡会让「右击桌面」那套逻辑再打开小组件中心
        e.stopPropagation()
        // 长按已经弹过菜单：Android 之后还会补一次系统菜单事件，别再重开一遍
        if (press.didLongPress()) return
        onMenu(id, e.clientX, e.clientY)
      }}
      aria-label={app.name}
      aria-haspopup="menu"
    >
      <AppTile id={id} />
      <div className="tip">{app.name}</div>
      <div className="run" />
    </button>
  )
}

export function Dock() {
  const shell = useShell()
  // 目录到位、快捷方式增删都会原地重建 `APP_MAP`：不订阅这份信号，
  // Dock 就会留着已经从 adm 目录里删掉的图标（或漏掉新加的应用）
  useRegistryVersion()
  /** 图标右键菜单（打开 / 新页面 / 固定 / 关闭 / 应用信息）与快捷应用卡片共用 */
  const menu = useAppMenu()
  /** 正在被拖的固定项。拖拽过程中经过别的图标就即时换位，松手不用再算落点 */
  const [dragId, setDragId] = useState<string | null>(null)

  const temp = shell.temp
  /** 桌面上一个窗口都没露出来（全收着或本来就没开），按钮就变成「还原」 */
  const deskShown = !shell.wins.some((w) => !w.min) && shell.wins.length > 0

  /**
   * `pinIdx` 只有固定栏的图标才给：它既是「可拖」的开关，也是落点位置。
   * 临时栏不参与重排（顺序跟开窗/关闭的先后绑定，拖了也没有语义）。
   */
  const item = (id: string, pinIdx?: number) => (
    <DockItem
      key={id}
      id={id}
      pinIdx={pinIdx}
      dragId={dragId}
      setDragId={setDragId}
      onMenu={menu.openAt}
    />
  )

  return (
    <>
      <div className={cx('dock', dragId && 'sorting')}>
        <button
          className="dock-item"
          onClick={() => shell.setLaunchpad(!shell.launchpad)}
          aria-label="启动台"
        >
          <div className="tile" style={tileVars(PAPER_TONE)}>
            {LAUNCH_ICON}
          </div>
          <div className="tip">启动台</div>
        </button>
        <div className="dock-sep" />
        <div className="dock-group">{shell.pinned.map((id, i) => item(id, i))}</div>
        {temp.length > 0 && <div className="dock-sep" />}
        <div className="dock-group">{temp.map((t) => item(t.id))}</div>
        {/* 系统动作与业务应用分开：最右边隔一条线，和原型里「下载 / 废纸篓」同一档 */}
        <div className="dock-sep" />
        <button
          className={cx('dock-item', deskShown && 'toggled')}
          onClick={() => shell.toggleDesktop()}
          aria-label={deskShown ? '还原窗口' : '回到桌面'}
        >
          <div className="tile" style={tileVars(PAPER_TONE)}>
            {DESK_ICON}
          </div>
          <div className="tip">{deskShown ? '还原窗口' : '回到桌面'}</div>
        </button>
      </div>

      {menu.node}
    </>
  )
}
