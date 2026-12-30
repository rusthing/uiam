/**
 * 窗口框：交通灯 + 「在新页面打开」+ 可拖拽标题栏 + 右上角刷新 + 八向改大小 + 内容区。
 *
 * 拖动用 Pointer Events 而不是 mousemove：指针捕获之后即使鼠标划过 iframe 或
 * 窗口外也不会丢事件，这是原型的 `makeDraggable` 想做但做不到的事。起始位置在
 * `pointerdown` 时冻结在 ref 里，所以拖动过程中 `win.x` 一直在变也不会自乘。
 *
 * 拖动只写 `transform`，不写 `left/top`：
 *   · 改 left/top 每帧都要重新布局，窗口那两层 100px 的阴影还要整块重画；
 *   · transform 只走合成器，阴影是同一块位图平移，不重绘。
 * 松手时才把最终坐标提交回 shell（落盘一次），拖拽期间连 `wins` 都不更新，
 * 因此桌面组件、其它窗口、所有已打开的联邦应用都不会跟着重渲染。
 *
 * 改大小同理，但多一件事：**钳制要按方向做**。往左拖时宽度变小、x 要跟着右移；
 * 碰到最小宽度后 x 就不能再动，否则窗口会「一边缩小一边往右跑」。所以下限判断
 * 在这里做，`resizeWin` 只负责落值。
 *
 * 内容区在组件内部渲染并 memo 化：父级（桌面）因为窗口开关/聚焦重渲染时，
 * 已经打开的应用不会跟着重渲染整棵树。
 */
import { Activity, memo, useEffect, useRef, useState } from 'react'
import { AppBody } from '../apps'
import { APP_MAP } from '../apps/meta'
import { AppIcon, tileVars } from '../apps/AppIcon'
import { capsOf } from '../apps/runtime'
import { openInNewPage, standaloneUrl } from '../apps/standalone'
import { useToast } from '../components/Toast'
import { useShellActions, useShellRoutes, type WinState } from './state'
import { useWindowView, type WindowView } from './window-store'
import { emitWindowNav, resetNav, useNavSnapshot } from './navigation'
import { useOccluded } from './occlusion'
import { emitWindowRefresh } from './refresh'
import { WindowOverlayContext } from './windowOverlay'
import { cx } from '../components/ui'

const MIN_W = 460
const MIN_H = 280
/** 标题栏不能钻到菜单栏底下 */
const MIN_Y = 26
/** 快照缺失时的稳定占位：所有 hooks 照常跑，渲染一个不占位的隐藏窗口 */
const EMPTY_VIEW: WindowView = {
  win: { id: '', x: 0, y: 0, w: MIN_W, h: MIN_H, min: true, max: false, z: 0 } as WinState,
  focused: false,
}
/** 和 state.tsx 的 moveWin 保持一致：窗口至少留 120px 在视口里 */
const KEEP_X = 120
const KEEP_Y = 60

type Dir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const DIRS: Dir[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

const TL_CLOSE = (
  <svg viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
    <path d="M2.2 2.2 5.8 5.8M5.8 2.2 2.2 5.8" />
  </svg>
)
const TL_MIN = (
  <svg viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
    <path d="M2 4h4" />
  </svg>
)
const TL_MAX = (
  <svg viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
    <path d="M2.2 5.8V2.2h3.6M5.8 2.2v3.6H2.2" />
  </svg>
)
/** 「在新页面打开」：方框 + 右上角出去的箭头，和浏览器里的「新窗口打开」同一套语汇 */
const TL_OPEN = (
  <svg
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M4.9 7.1 9.5 2.5" />
    <path d="M5.8 2.5h3.7v3.7" />
    <path d="M9.2 6.8V9a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1h2.2" />
  </svg>
)
/**
 * 「刷新」：一圈带缺口的箭头，和浏览器里的刷新同一套语汇。
 *
 * 几何直接沿用 `components/icons.tsx` 的 `IconRefresh`（24 视框的 lucide 路径）：
 * 12px 上箭头腿必须够长才看得出方向，12 视框画不出这个比例。描边降到 2.4，
 * 实际约 1.2px，和旁边「在新页面打开」的 1.3 一样重。
 */
const TL_RELOAD = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M21 12a9 9 0 1 1-3-6.7" />
    <path d="M21 3v6h-6" />
  </svg>
)
/** 后退 / 前进：浏览器同款箭头，放在刷新左边，共用 24 视框的 lucide 路径 */
const TL_BACK = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M19 12H5" />
    <path d="m12 19-7-7 7-7" />
  </svg>
)
const TL_FORWARD = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M5 12h14" />
    <path d="m12 5 7 7-7 7" />
  </svg>
)

interface WindowFrameProps {
  /** 只传 id：几何 / 焦点 / 标题 / 路径自己按 id 订阅，避免被别的窗口重渲带着走 */
  id: string
}

export const WindowFrame = memo(function WindowFrame({ id }: WindowFrameProps) {
  const view = useWindowView(id)
  /**
   * 窗口刚被关掉、快照已清空的那一帧桌面还没摘掉这个 key。给一份稳定的空壳，
   * 让下面的 hooks 照常调用（hooks 不能放进条件分支）。
   */
  const { win, focused, title, path } = view ?? EMPTY_VIEW
  const { focusWin, closeWin, minimizeWin, toggleMax, moveWin, resizeWin, ejectWin } =
    useShellActions()
  /** 弹窗被拦截时要说清楚，否则用户点了按钮只看到窗口没动 */
  const toast = useToast()
  /** 低频表：刷新要把历史重置到应用入口，和联邦适配器的 initialPath 保持同一口径 */
  const routes = useShellRoutes()
  const app = APP_MAP[win.id]
  /** 能独立打开才给按钮：内置应用没有浏览器里的独立地址 */
  const openHref = app ? standaloneUrl(app, path) : null
  /**
   * 刷新按钮只给「窗内真有一个文档 / 组件」的应用：external 是在新标签页跑的，
   * pending 连渲染器都没有，给它们一个刷新按钮等于给一个空动作。
   */
  const canRefresh = !!app && app.mode !== 'external' && app.mode !== 'pending'
  /**
   * 前进 / 后退只给「窗内真有路由可走」的应用：联邦模块和 iframe 会回报路径，
   * 内置面板（网关、设置等）用的是自己的 tab 状态，external / pending 连内容都没有。
   */
  const canNavigate =
    !!app && capsOf(app).route && (app.mode === 'federation' || app.mode === 'iframe')
  /** 只订阅历史可用性，不跟着 shell 的几何 / 焦点状态重渲染 */
  const nav = useNavSnapshot(win.id)
  /**
   * 被更高的窗完全盖住时，和最小化一样停掉子树 effect：联邦应用的秒级时钟、
   * 轮询、WebSocket 都不该在看不见的时候继续烧主线程。只订阅自己这一位，
   * 遮挡翻转时不会带着别的窗口重渲染。
   */
  const occluded = useOccluded(win.id)
  /**
   * 应用不接管刷新时的兜底：改 key 把内容区整块重挂。
   *
   * 重挂只重置窗内这棵组件树，窗口本身（位置、尺寸、层叠、标题栏）一动不动，
   * 所以看起来是「重新取一次数据」而不是「重新开一次窗口」。
   */
  const [rev, setRev] = useState(0)
  /** 刷新的一圈转动；只做「收到了」的反馈，不假装知道应用什么时候加载完 */
  const [refreshing, setRefreshing] = useState(false)
  const spinTimer = useRef(0)
  /** 窗口卸载时清掉定时器：否则 620ms 后还会往一棵已经没了的树上 setState */
  useEffect(() => () => window.clearTimeout(spinTimer.current), [])
  const refresh = () => {
    // 刷新等价于回到应用入口：前进 / 后退历史里的旧路径不再有意义
    resetNav(win.id, routes[win.id] ?? app?.route ?? '/')
    if (!emitWindowRefresh(win.id)) setRev((v) => v + 1)
    setRefreshing(true)
    // 连点时重新计时（动画本身是无限循环，延长即可，不用重启）
    window.clearTimeout(spinTimer.current)
    spinTimer.current = window.setTimeout(() => setRefreshing(false), 620)
  }
  /**
   * 拖动 / 改大小的过程中要关掉几何过渡（`.live`）。开着过渡的话，每帧新坐标都
   * 被 0.24s 的缓动追着走，窗口会像拖着一根橡皮筋——拖拽必须是 1:1 跟手。
   */
  const [live, setLive] = useState(false)
  /**
   * 窗口内弹层宿主：内置应用的 Modal / Drawer 挂到这里，fixed 的包含块就是
   * 窗口内容区，弹层只盖这扇窗、不溢出到桌面（见 windowOverlay.ts）。
   */
  const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null)
  /** 拖拽期间的位移，只用于 transform 预览；松手后清零并一次性提交坐标 */
  const [dragOffset, setDragOffset] = useState<{ dx: number; dy: number } | null>(null)
  const drag = useRef<{
    sx: number
    sy: number
    x: number
    y: number
    /** 钳制后的最新目标位置 */
    lastX: number
    lastY: number
    moved: boolean
  } | null>(null)
  /** pointermove 可能比屏幕刷新快，攒到下一帧再更新一次状态 */
  const frame = useRef(0)

  const onBarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    // 交通灯、「在新页面打开」、前进后退和刷新上的点击不要被拖拽逻辑吞掉
    if ((e.target as HTMLElement).closest('.tl, .win-open, .win-nav, .win-refresh')) return
    // 聚焦交给根节点的 pointerdown 统一处理，避免和冒泡重复调用（z 连跳两次）
    if (win.max) return
    // 不在这里 setLive：单击标题栏也会触发 pointerdown，进出 .live 会切
    // transition / 合成层，看起来像闪一下。真正开始移动时再切。
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      sx: e.clientX,
      sy: e.clientY,
      x: win.x,
      y: win.y,
      lastX: win.x,
      lastY: win.y,
      moved: false,
    }
  }

  const onBarPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const nx = Math.min(
      Math.max(d.x + e.clientX - d.sx, KEEP_X - win.w),
      window.innerWidth - KEEP_X,
    )
    const ny = Math.min(
      Math.max(d.y + e.clientY - d.sy, MIN_Y),
      window.innerHeight - KEEP_Y,
    )
    d.lastX = nx
    d.lastY = ny
    if (nx === d.x && ny === d.y) return
    if (!d.moved) setLive(true)
    d.moved = true
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      const cur = drag.current
      if (!cur) return
      setDragOffset({ dx: cur.lastX - cur.x, dy: cur.lastY - cur.y })
    })
  }

  const onBarPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (frame.current) {
      cancelAnimationFrame(frame.current)
      frame.current = 0
    }
    const d = drag.current
    drag.current = null
    if (d?.moved) {
      // 提交和清预览在同一次事件里批处理：新 left/top 与「去掉 transform」同帧生效
      moveWin(win.id, d.lastX, d.lastY)
      setDragOffset(null)
      // 多留一帧再恢复几何过渡，否则 left/top 会从旧值再补一段 0.24s 的动画
      requestAnimationFrame(() => setLive(false))
    } else {
      setDragOffset(null)
      setLive(false)
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const resize = useRef<{
    dir: Dir
    sx: number
    sy: number
    x: number
    y: number
    w: number
    h: number
  } | null>(null)
  /**
   * 改大小比拖动重：每一帧都要改 width/height（触发布局），四层 100px 阴影
   * 跟着重算，还要写一次 wins。pointermove 比屏幕刷新快，所以和拖动一样攒到
   * 下一帧只提交一次；松手时若有未提交的那帧，先冲掉再收尾。
   */
  const resizeFrame = useRef(0)
  const pendingGeo = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  useEffect(
    () => () => {
      if (resizeFrame.current) cancelAnimationFrame(resizeFrame.current)
    },
    [],
  )

  const onResizeDown = (dir: Dir) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    // 别让把手上的按下冒泡到窗口 / 标题栏，否则会顺手触发一次拖动或聚焦抬升
    e.stopPropagation()
    e.preventDefault()
    if (win.max) return
    focusWin(win.id)
    setLive(true)
    e.currentTarget.setPointerCapture(e.pointerId)
    resize.current = { dir, sx: e.clientX, sy: e.clientY, x: win.x, y: win.y, w: win.w, h: win.h }
  }

  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = resize.current
    if (!r) return
    const dx = e.clientX - r.sx
    const dy = e.clientY - r.sy
    let { x, y, w, h } = r
    if (r.dir.includes('e')) w = Math.max(MIN_W, r.w + dx)
    if (r.dir.includes('s')) h = Math.max(MIN_H, r.h + dy)
    // 往左/上拖：先按新宽度反推 x，再钳制；顺序反了窗口会一边缩小一边漂
    if (r.dir.includes('w')) {
      w = Math.max(MIN_W, r.w - dx)
      x = r.x + r.w - w
    }
    if (r.dir.includes('n')) {
      h = Math.max(MIN_H, r.h - dy)
      y = r.y + r.h - h
      if (y < MIN_Y) {
        h -= MIN_Y - y
        y = MIN_Y
      }
    }
    pendingGeo.current = { x, y, w, h }
    if (resizeFrame.current) return
    resizeFrame.current = requestAnimationFrame(() => {
      resizeFrame.current = 0
      const geo = pendingGeo.current
      pendingGeo.current = null
      if (geo) resizeWin(win.id, geo)
    })
  }

  const onResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    setLive(false)
    if (resizeFrame.current) {
      cancelAnimationFrame(resizeFrame.current)
      resizeFrame.current = 0
    }
    // 最后一帧还没提交就松手：补上，否则窗口会停在倒数第二帧的尺寸
    const geo = pendingGeo.current
    pendingGeo.current = null
    if (geo) resizeWin(win.id, geo)
    if (!resize.current) return
    resize.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  return (
    <div
      className={cx(
        'window open',
        focused && 'focus',
        win.max && 'max',
        live && 'live',
        win.anim && `anim-${win.anim}`,
      )}
      style={{
        left: win.x,
        top: win.y,
        width: win.w,
        height: win.h,
        zIndex: win.z,
        display: win.min ? 'none' : undefined,
        transform: dragOffset
          ? `translate3d(${dragOffset.dx}px, ${dragOffset.dy}px, 0)`
          : undefined,
      }}
      onPointerDown={() => focusWin(win.id)}
      role="region"
      aria-label={app?.name ?? win.id}
    >
      <div
        className="win-bar mac"
        onPointerDown={onBarPointerDown}
        onPointerMove={onBarPointerMove}
        onPointerUp={onBarPointerUp}
        onPointerCancel={onBarPointerUp}
        onDoubleClick={() => toggleMax(win.id)}
      >
        <div className="win-lead">
          <div className="traffic">
            <button
              className="tl c"
              title="关闭"
              aria-label="关闭窗口"
              onClick={() => closeWin(win.id)}
            >
              {TL_CLOSE}
            </button>
            <button
              className="tl m"
              title="最小化"
              aria-label="最小化窗口"
              onClick={() => minimizeWin(win.id)}
            >
              {TL_MIN}
            </button>
            <button
              className="tl z"
              title="缩放"
              aria-label="最大化窗口"
              onClick={() => toggleMax(win.id)}
            >
              {TL_MAX}
            </button>
          </div>
          {openHref && (
            <button
              className="win-open"
              type="button"
              title="在新页面打开（关闭当前窗口）"
              aria-label="在新页面打开"
              onClick={() => {
                if (!app) return
                const page = openInNewPage(app, path)
                if (page.result === 'unsupported') {
                  toast.error('该应用没有可独立打开的地址')
                  return
                }
                // 退场动画在前台演完后才开新页；被拦截则让 ejectWin 撤销退场
                ejectWin(win.id, () => {
                  if (page.reveal() === 'blocked') {
                    toast.error('浏览器拦截了新页面，请允许本站打开弹窗后再试')
                    return false
                  }
                  return true
                })
              }}
              // 标题栏双击是「最大化」；在按钮上连点两下不该顺手把窗口拉全屏
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {TL_OPEN}
            </button>
          )}
        </div>
        <div className="win-title">
          {app && (
            <span className="mini" style={tileVars(app.tone)}>
              <AppIcon id={app.id} />
            </span>
          )}
          {title ?? app?.name ?? win.id}
        </div>
        <div className="win-bar-extra">
          {canNavigate && (
            <>
              <button
                className="win-nav"
                type="button"
                title="后退"
                aria-label="后退"
                disabled={!nav.canBack}
                onClick={() => emitWindowNav(win.id, 'back')}
                // 标题栏双击是「最大化」；在按钮上连点两下不该顺手把窗口拉全屏
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {TL_BACK}
              </button>
              <button
                className="win-nav"
                type="button"
                title="前进"
                aria-label="前进"
                disabled={!nav.canForward}
                onClick={() => emitWindowNav(win.id, 'forward')}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {TL_FORWARD}
              </button>
            </>
          )}
          {canRefresh && (
            <button
              className={cx('win-refresh', refreshing && 'busy')}
              type="button"
              title="刷新"
              aria-label="刷新窗口内容"
              onClick={refresh}
              // 标题栏双击是「最大化」；在按钮上连点两下不该顺手把窗口拉全屏
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {TL_RELOAD}
            </button>
          )}
        </div>
      </div>
      <div className="win-body">
        {/*
         * 最小化、或被更高的窗完全盖住时，窗口仍挂在 DOM 上（前者由根节点
         * `display:none`，后者视觉上本就看不见），但里面跑的是整棵联邦应用：
         * React Query 轮询、session watch、秒级时钟、dtw 的 WebSocket 都会照样
         * 烧主线程。浏览器只看 visibilityState，桌面窗被盖住时它仍是 visible，
         * 所以这些后台任务不会自己停。Activity 的 hidden 会销毁子树的所有
         * effect（保留组件状态），露出时再重建——多开几扇窗时，只有真正看得见
         * 的那扇在跑后台。
         */}
        <WindowOverlayContext.Provider value={overlayHost}>
          <Activity mode={win.min || occluded ? 'hidden' : 'visible'} name={win.id}>
            <AppBody key={rev} id={win.id} />
          </Activity>
        </WindowOverlayContext.Provider>
      </div>

      {/* 窗口内弹层宿主：与 .federation-app 同手法建 fixed 包含块，弹层不溢出窗体 */}
      <div className="win-overlay-host" ref={setOverlayHost} />

      {/* 八个把手贴着窗口边缘，最外 6px 是热区；最大化时不给，和 macOS 一致 */}
      {!win.max &&
        DIRS.map((dir) => (
          <div
            key={dir}
            className={`rz rz-${dir}`}
            onPointerDown={onResizeDown(dir)}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeUp}
            onPointerCancel={onResizeUp}
            aria-hidden="true"
          />
        ))}
    </div>
  )
})
