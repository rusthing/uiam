/**
 * 网关配置图：监听器 → 路由 → 目标（LB / Host / Static）→ 后端，四列一条链路。
 *
 * ## 为什么用「测量 + SVG 曲线」而不是纯 CSS 连线
 *
 * 纯 CSS 只能画「同一行内」的直线。这里真正要表达的是**汇聚**：三条路由指向同一个
 * `adm-lb` 时，那个 LB 只该有一个节点，三条线弯上去汇到它——这正是「哪几条路由
 * 共用一个负载均衡器」这个问题的答案。所以节点按正常文档流排（高度自适应内容），
 * 连线的坐标在渲染后从 DOM 量出来，再用三次贝塞尔画。
 *
 * 测量在三种时机重跑：数据变化、容器尺寸变化（ResizeObserver）、字体加载完成
 * （`document.fonts.ready`，否则中文回退字体替换会让第一帧坐标偏掉）。
 *
 * ## 行怎么来的
 *
 * 一张 CSS Grid，行由路由决定，见 `model.ts`。监听器节点跨它那几行并垂直居中，
 * 目标节点落在第一条引用它的路由那一行。
 *
 * ## 谁在滚
 *
 * `.gg-scroll` 是**唯一**的滚动容器（横竖都它滚），题头 `sticky top` 钉住。上一版把
 * 横向滚动放在外层 `.cfg-canvas`，而 `overflow-x: auto` 会让同一元素在纵向上也变成
 * 滚动容器，于是题头的 sticky 参照物成了「一个永远不纵向滚动的盒子」——看起来就是
 * 「题头跟着一起滚走了」。滚动收进这里之后，sticky 才有一个真的会滚的参照物。
 *
 * ## 缩放为什么用 zoom 而不是 transform
 *
 * `transform: scale()` 不改变布局尺寸，滚动条范围会跟视觉尺寸对不上，得再拿一层
 * 撑高的 stage 去补，而且 `getBoundingClientRect` 与 `scrollWidth` 会开始互相打架。
 * `zoom` 是**布局级**缩放：滚动范围、sticky、文本排版全部跟着变，代价只是量出来的
 * 坐标要多除一次缩放系数（见 `measure`）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { describeAddrs, describeBalancer, describeMatcher, listenerTlsCount, routeFlags, unknownUriKeys } from '@/lib/config-format'
import { parseJson } from '@/lib/json'
import type { Balancer, Gateway, Listener, Route } from '../../lib/types'
import {
  IconAlert,
  IconArrowDown,
  IconArrowUp,
  IconCopy,
  IconEdit,
  IconFit,
  IconGrip,
  IconImport,
  IconLink,
  IconMap,
  IconMinus,
  IconPlus,
  IconTrash,
} from '../../components/icons'
import { Switch } from '../../components/Switch'
import { cx } from '../../components/ui'
import type { GlobalKey } from './global'
import {
  backendKey,
  buildGraph,
  isShadowed,
  listenerKey,
  routeKey,
  targetSummary,
  type Lane,
  type TargetSlot,
} from './model'

export type Selection =
  | { kind: 'listener'; id: string }
  | { kind: 'route'; id: string }
  | { kind: 'balancer'; id: string }
  | { kind: 'backend'; balancerId: string; index: number }
  | { kind: 'global'; key: GlobalKey }

interface Box {
  x: number
  y: number
  w: number
  h: number
}

const ZOOM_MIN = 0.4
const ZOOM_MAX = 1.8
const clampZoom = (k: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(k * 100) / 100))

/** 两次测量的结果是否完全一样（差 0.5px 以内算一样，亚像素抖动不值得重渲染） */
function sameBoxes(a: Record<string, Box>, b: Record<string, Box>): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  for (const k of ka) {
    const x = a[k]
    const y = b[k]
    if (!y) return false
    if (
      Math.abs(x.x - y.x) > 0.5 ||
      Math.abs(x.y - y.y) > 0.5 ||
      Math.abs(x.w - y.w) > 0.5 ||
      Math.abs(x.h - y.h) > 0.5
    ) {
      return false
    }
  }
  return true
}

function Card({
  nodeKey,
  selected,
  onClick,
  onActivate,
  className,
  actions,
  children,
}: {
  nodeKey: string
  selected: boolean
  onClick?: () => void
  /**
   * 双击卡片 = 打开编辑表单。
   *
   * 卡片上已经有「编辑」按钮，但它只有 11px，缩到 60% 时目标不到 7px——那是
   * 「先找到按钮再瞄准」的两步动作。双击是**整张卡片都是热区**的一步动作，
   * 也是桌面里「打开这个东西」的通用手势。
   */
  onActivate?: () => void
  className?: string
  /** 卡片右上角悬浮操作栏：编辑 / 加目标 / 删除。**操作在卡片上，不在属性栏里** */
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div
      data-node={nodeKey}
      className={cx('gnode', className, selected && 'on')}
      onClick={onClick}
      onDoubleClick={(e) => {
        if (!onActivate) return
        // 卡片里还嵌着开关、操作按钮、拖动把手：双击它们不应该顺手弹出表单
        // （双击开关会先切两次状态再开表单，最容易被误当成「开关坏了」）
        if ((e.target as HTMLElement).closest('button, a, input, label, [role="switch"]')) return
        e.stopPropagation()
        onActivate()
      }}
      onMouseDown={(e) => {
        // 双击的第二下浏览器会顺手选中一个词，表单弹出来时背后留着半截高亮；
        // 只拦 detail > 1，单击拖选文字（复制地址、匹配器）仍然正常
        if (onActivate && e.detail > 1) e.preventDefault()
      }}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onClick()
              }
            }
          : undefined
      }
    >
      {actions && <span className="gnode-acts">{actions}</span>}
      {children}
    </div>
  )
}

/**
 * 悬停说明（hint）。
 *
 * 为什么不把文字展开在按钮里：一展开按钮就变宽，整条工具条跟着往左挪，鼠标下的
 * 目标会跑 —— 想点「删除」结果点到「连目标」，这是最伤的一类交互 bug。
 * 所以 hint 走**浮层**，不参与布局。
 *
 * 为什么用 portal + `position: fixed` 而不是卡片里的绝对定位气泡：卡片上方是
 * sticky 的泳道题头（z-index 3），绝对定位的气泡会被它压住（实测
 * `elementFromPoint` 命中的是题头）；挂在 body 上就没有这个问题，也不会被
 * `.gg-scroll` 的 overflow 裁掉。
 */
function Hint({ at, text }: { at: { x: number; y: number; above: boolean }; text: string }) {
  return createPortal(
    <span
      className="gnode-hint"
      style={{
        left: at.x,
        top: at.y,
        transform: at.above ? 'translate(-50%, calc(-100% - 6px))' : 'translate(-50%, 6px)',
      }}
      role="tooltip"
    >
      {text}
    </span>,
    document.body,
  )
}

/** 悬停 / 聚焦时把 hint 锚点算出来（视口坐标，不受 zoom 影响） */
function useHint() {
  const [at, setAt] = useState<{ x: number; y: number; above: boolean } | null>(null)
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    // 上方不够就翻到下面，别让 hint 跑出窗口
    const above = r.top > 42
    setAt({ x: r.left + r.width / 2, y: above ? r.top : r.bottom, above })
  }
  return { at, show, hide: () => setAt(null) }
}

/**
 * 卡片右上角的操作按钮。
 *
 * `tip` 是给人看的短标签（「连目标」），`title` 留给读屏（「新建目标 / 连到已有目标」）。
 * 不再用原生 `title`：它要悬停一秒才出来、字体和配色跟不了主题。
 */
function Act({
  title,
  tip,
  onClick,
  danger,
  disabled,
  children,
}: {
  title: string
  tip?: string
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void
  danger?: boolean
  disabled?: boolean
  children: React.ReactNode
}) {
  const hint = useHint()
  return (
    <>
      <button
        type="button"
        className={cx('gnode-act', danger && 'danger')}
        aria-label={title}
        disabled={disabled}
        onPointerEnter={(e) => hint.show(e.currentTarget)}
        onPointerLeave={hint.hide}
        onFocus={(e) => hint.show(e.currentTarget)}
        onBlur={hint.hide}
        onClick={(e) => {
          e.stopPropagation()
          // 点开表单 / 菜单后 hint 要立刻收：鼠标没动，pointerleave 不会自己触发
          hint.hide()
          onClick(e)
        }}
      >
        {children}
      </button>
      {hint.at && <Hint at={hint.at} text={tip ?? title} />}
    </>
  )
}

/**
 * 拖拽把手：**不是按钮行为**，按下即开始拖。
 *
 * 为什么不整张卡片可拖：卡片本身是「点一下选中」的按钮，全卡可拖就得加移动阈值，
 * 手一抖就变成拖动、点不中；而且卡片里有文字，拖动时还会选中文本。
 * 把手是独立的一小块，语义干净。
 */
function GripAct({
  title,
  onDown,
}: {
  title: string
  onDown: (e: React.PointerEvent<HTMLButtonElement>) => void
}) {
  const hint = useHint()
  return (
    <>
      <button
        type="button"
        className="gnode-act grip"
        aria-label={title}
        onPointerDown={(e) => {
          hint.hide()
          onDown(e)
        }}
        onPointerEnter={(e) => hint.show(e.currentTarget)}
        onPointerLeave={hint.hide}
        onClick={(e) => e.stopPropagation()}
      >
        <IconGrip size={11} />
      </button>
      {hint.at && <Hint at={hint.at} text="拖动排序" />}
    </>
  )
}


/* ---------------------------------------------------------------- 各类节点 */

function ListenerNode({
  lane,
  selected,
  clipboardName,
  onSelect,
  onToggle,
  onEdit,
  onDelete,
  onPaste,
}: {
  lane: Lane
  selected: boolean
  /** 剪贴板里那条路由的名字；为空时粘贴按钮不可用 */
  clipboardName: string | null
  onSelect: () => void
  onToggle: () => void
  onEdit: () => void
  onDelete: () => void
  /** 把剪贴板里的路由粘到这个监听器；同名时由上层弹覆盖确认 */
  onPaste: () => void
}) {
  const { listener } = lane
  const addrs = describeAddrs(listener.addrsJson)
  const tlsCount = listenerTlsCount(listener.addrsJson)
  return (
    <Card
      nodeKey={listenerKey(listener.id)}
      selected={selected}
      onClick={onSelect}
      onActivate={onEdit}
      className={cx('gnode-listener', !listener.enabled && 'off')}
      actions={
        <>
          <Act
            title={clipboardName ? `粘贴路由「${clipboardName}」` : '剪贴板里还没有路由'}
            tip="粘贴路由"
            onClick={onPaste}
            disabled={!clipboardName}
          >
            <IconImport size={11} />
          </Act>
          <Act title="编辑监听器" tip="编辑" onClick={onEdit}>
            <IconEdit size={11} />
          </Act>
          <Act title="删除监听器" tip="删除" onClick={onDelete} danger>
            <IconTrash size={11} />
          </Act>
        </>
      }
    >
      <div className="gnode-h">
        <span className={cx('gnode-kind', listener.kind === 1 ? 'http' : 'tcp')}>
          {listener.kind === 1 ? 'HTTP' : 'TCP'}
        </span>
        {tlsCount > 0 && (
          <span className="gnode-tag tls" title={`${tlsCount} 个地址绑了 TLS 证书`}>
            TLS ×{tlsCount}
          </span>
        )}
        <span className="gnode-n">{lane.routes.length} 条</span>
        <Switch on={listener.enabled} onChange={onToggle} label="启用监听器" />
      </div>
      <div className="gnode-addrs mono">{addrs.join('\n') || '未配置地址'}</div>
      {listener.remark && <div className="gnode-sub">{listener.remark}</div>}
    </Card>
  )
}

function RouteNode({
  route,
  index,
  shadowed,
  selected,
  onSelect,
  onToggle,
  onEdit,
  onDelete,
  onCopy,
  onAddTarget,
  onMove,
  onGripDown,
  dragging,
  first,
  last,
}: {
  route: Route
  index: number
  shadowed: boolean
  selected: boolean
  onSelect: () => void
  onToggle: () => void
  onEdit: () => void
  onDelete: () => void
  /** 复制这条路由到剪贴板 */
  onCopy: () => void
  onAddTarget: (at: { x: number; y: number }) => void
  /** 上移 / 下移一位：顺序就是匹配优先级，挪一格是最常用的一次调整 */
  onMove: (delta: -1 | 1) => void
  onGripDown: (e: React.PointerEvent<HTMLButtonElement>) => void
  dragging: boolean
  first: boolean
  last: boolean
}) {
  const flags = routeFlags(
    route.toJson,
    route.logJson,
    route.filtersJson,
    route.auth,
    route.timeoutJson,
    route.limitJson,
  )
  const ignored = unknownUriKeys(route.toJson)
  return (
    <Card
      nodeKey={routeKey(route.id)}
      selected={selected}
      onClick={onSelect}
      onActivate={onEdit}
      className={cx('gnode-route', !route.enabled && 'off', shadowed && 'warn', dragging && 'dragging')}
      actions={
        <>
          <GripAct title="拖动调整匹配顺序" onDown={onGripDown} />
          <Act title="上移一位（更优先匹配）" tip="上移" onClick={() => onMove(-1)} disabled={first}>
            <IconArrowUp size={11} />
          </Act>
          <Act title="下移一位" tip="下移" onClick={() => onMove(1)} disabled={last}>
            <IconArrowDown size={11} />
          </Act>
          <Act title="编辑路由" tip="编辑" onClick={onEdit}>
            <IconEdit size={11} />
          </Act>
          <Act title="复制路由" tip="复制" onClick={onCopy}>
            <IconCopy size={11} />
          </Act>
          <Act
            title="新建目标 / 连到已有目标"
            tip="连目标"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect()
              onAddTarget({ x: box.right + 6, y: box.top })
            }}
          >
            <IconLink size={11} />
          </Act>
          <Act title="删除路由" tip="删除" onClick={onDelete} danger>
            <IconTrash size={11} />
          </Act>
        </>
      }
    >
      <div className="gnode-h">
        <span className="gnode-num">{index + 1}</span>
        <span className="gnode-title">{route.name}</span>
        {shadowed && (
          <span className="gnode-flag" title="上一条前缀已覆盖这个路径，永远命中不到">
            <IconAlert size={11} />
          </span>
        )}
        <Switch on={route.enabled} onChange={onToggle} label="启用路由" />
      </div>
      <div className="gnode-m mono">{describeMatcher(route.matcherJson)}</div>
      {(flags.length > 0 || ignored.length > 0) && (
        <div className="gnode-tags">
          {flags.map((f) => (
            <span key={f} className="gnode-tag" title="转发时的行为，偏离了 gatex 默认值">
              {f}
            </span>
          ))}
          {ignored.length > 0 && (
            <span
              className="gnode-tag bad"
              title="uri 里这些键 gatex 不认识，渲染时会被静默丢掉"
            >
              忽略 {ignored.join(', ')}
            </span>
          )}
        </div>
      )}
    </Card>
  )
}

function TargetNode({
  slot,
  selected,
  onSelect,
  onToggle,
  onEdit,
  onDelete,
  staticRoot,
}: {
  slot: TargetSlot
  selected: boolean
  onSelect: () => void
  onToggle: () => void
  onEdit: () => void
  onDelete?: () => void
  staticRoot?: string
}) {
  const { title, sub } = targetSummary(slot)
  const isEntity = slot.kind === 'lb' && slot.balancer
  const info = slot.balancer ? describeBalancer(slot.balancer.configJson) : undefined
  const hc = info?.healthCheck
  return (
    <Card
      nodeKey={slot.key}
      selected={selected}
      onClick={onSelect}
      onActivate={onEdit}
      className={cx('gnode-target', slot.kind, slot.balancer && !slot.balancer.enabled && 'off')}
      actions={
        <>
          <Act
            title={isEntity ? '编辑负载均衡器' : '编辑这条路由的转发目标'}
            tip={isEntity ? '编辑' : '改目标'}
            onClick={onEdit}
          >
            <IconEdit size={11} />
          </Act>
          {onDelete && (
            <Act title="删除负载均衡器" tip="删除" onClick={onDelete} danger>
              <IconTrash size={11} />
            </Act>
          )}
        </>
      }
    >
      <div className="gnode-h">
        <span className="gnode-title">{title}</span>
        {isEntity ? (
          <Switch
            on={Boolean(slot.balancer?.enabled)}
            onChange={onToggle}
            label="启用负载均衡器"
          />
        ) : (
          <span className="gnode-flag mute" title="它是路由的转发目标，启停由所在路由决定">
            随路由
          </span>
        )}
      </div>
      <div className="gnode-m">{sub}</div>
      {slot.kind === 'lb' && hc && (
        <div className="gnode-m">
          {hc.configured
            ? `健康检查 ${hc.kind ?? '?'} · ${hc.frequency ?? '—'}`
            : '健康检查 · 渲染默认'}
          {info?.updateFrequency ? ` · ${info.updateFrequency} 更新` : ''}
        </div>
      )}
      {slot.kind === 'static' && staticRoot && <div className="gnode-m mono">{staticRoot}</div>}
      {slot.kind === 'lb' && slot.refs > 1 && (
        <div className="gnode-sub">{slot.refs} 条路由共用</div>
      )}
    </Card>
  )
}

function BackendNode({
  balancerId,
  index,
  addr,
  selected,
  onSelect,
  onEdit,
}: {
  balancerId: string
  index: number
  addr: string
  selected: boolean
  onSelect: () => void
  onEdit: () => void
}) {
  return (
    <Card
      nodeKey={backendKey(balancerId, index)}
      selected={selected}
      onClick={onSelect}
      onActivate={onEdit}
      className="gnode-backend"
      actions={
        <Act title="编辑所属负载均衡器" tip="编辑" onClick={onEdit}>
          <IconEdit size={11} />
        </Act>
      }
    >
      <span className="gnode-dot" />
      <span className="mono">{addr}</span>
    </Card>
  )
}

/* ---------------------------------------------------------------- 预览图 */

const MAP_W = 156
const MAP_H = 104

function mapTone(key: string): string {
  if (key.startsWith('l:')) return 'l'
  if (key.startsWith('r:')) return 'r'
  if (key.startsWith('lb:')) return 'lb'
  if (key.startsWith('x:')) return 'x'
  return 'b'
}

/**
 * 预览图：整张图缩成一张小地图，蓝框 = 当前看得见的范围。
 *
 * 图一旦长起来（20 条路由就两屏），「我在哪、右边还有什么」靠滚动条是看不出来的。
 * 点小地图任意位置直接跳过去，比拖滚动条快。
 */
function Minimap({
  boxes,
  size,
  view,
  scroll,
  zoom,
  onJump,
  onHide,
}: {
  boxes: Record<string, Box>
  size: { w: number; h: number }
  view: { w: number; h: number }
  scroll: { left: number; top: number }
  zoom: number
  onJump: (left: number, top: number) => void
  onHide: () => void
}) {
  const s = size.w > 0 && size.h > 0 ? Math.min(MAP_W / size.w, MAP_H / size.h) : 0
  if (s <= 0) return null
  const mw = Math.max(24, size.w * s)
  const mh = Math.max(18, size.h * s)
  const entries = Object.entries(boxes)

  const jump = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const cx = ((e.clientX - r.left) / s) * zoom
    const cy = ((e.clientY - r.top) / s) * zoom
    onJump(cx - view.w / 2, cy - view.h / 2)
  }

  return (
    <div className="gg-map" title="点一下跳到那里">
      <button className="gg-map-x" onClick={onHide} title="收起预览图" aria-label="收起预览图">
        ×
      </button>
      <svg width={mw} height={mh} onClick={jump} role="presentation">
        {entries.map(([key, b]) => (
          <rect
            key={key}
            x={b.x * s}
            y={b.y * s}
            width={Math.max(1.5, b.w * s)}
            height={Math.max(1.5, b.h * s)}
            rx={1}
            className={cx('gg-map-n', mapTone(key))}
          />
        ))}
        <rect
          className="gg-map-vp"
          x={(scroll.left / zoom) * s}
          y={(scroll.top / zoom) * s}
          width={Math.max(6, (view.w / zoom) * s)}
          height={Math.max(6, (view.h / zoom) * s)}
          rx={1.5}
        />
      </svg>
    </div>
  )
}

/* ---------------------------------------------------------------- 主体 */

export function GatewayGraph({
  gateway,
  listeners,
  routes,
  balancers,
  selected,
  onSelect,
  onToggleListener,
  onToggleRoute,
  onToggleBalancer,
  onEdit,
  onDelete,
  onAddRoute,
  onAddListener,
  onAddBalancer,
  onAddTarget,
  onMoveRoute,
  onReorderRoutes,
  clipboardName,
  onCopyRoute,
  onPasteRoute,
}: {
  gateway: Gateway
  listeners: Listener[]
  routes: Route[]
  balancers: Balancer[]
  selected: Selection | null
  onSelect: (sel: Selection | null) => void
  onToggleListener: (listener: Listener) => void
  onToggleRoute: (route: Route) => void
  onToggleBalancer: (balancer: Balancer) => void
  onEdit: (sel: Selection) => void
  onDelete: (sel: Selection) => void
  onAddRoute: (listenerId: string) => void
  onAddListener: () => void
  onAddBalancer: () => void
  /** 从路由卡片给这条路由新建 / 连一个目标；`at` 是弹出面板的锚点（视口坐标） */
  onAddTarget: (route: Route, at: { x: number; y: number }) => void
  /** 组内上移/下移一位 */
  onMoveRoute: (route: Route, delta: -1 | 1) => void
  /** 拖动后落定的整组顺序（含被拖的那条），`orderedIds` 是新顺序的完整列表 */
  onReorderRoutes: (listenerId: string, orderedIds: string[]) => void
  /** 剪贴板里那条路由的名字；为空时各监听器的粘贴按钮不可用 */
  clipboardName: string | null
  onCopyRoute: (route: Route) => void
  /** 把剪贴板里的路由粘到某个监听器；目标已有同名路由时由上层弹覆盖确认 */
  onPasteRoute: (listenerId: string) => void
}) {
  const model = useMemo(() => buildGraph(listeners, routes, balancers), [listeners, routes, balancers])
  const staticRoot = useMemo(() => {
    const d = parseJson(gateway.staticJson)
    if (!d || typeof d !== 'object' || Array.isArray(d)) return ''
    return String((d as Record<string, unknown>)['root-dir'] ?? '')
  }, [gateway.staticJson])

  const scrollRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef(1)
  const rafRef = useRef(0)

  const [boxes, setBoxes] = useState<Record<string, Box>>({})
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [view, setView] = useState({ w: 0, h: 0 })
  const [scroll, setScroll] = useState({ left: 0, top: 0 })
  const [zoom, setZoom] = useState(1)
  const [mapOpen, setMapOpen] = useState(true)
  // 图还没超出可视区域时，小地图只会把整张图放大成一块蓝框——既不提供信息，
  // 又盖住右下角。只有真的需要「知道我在哪」时才显示它。
  const mapAvailable = view.w > 0 && (size.w > view.w + 1 || size.h > view.h + 1)

  /* ------------------------------------------------------ 拖动路由调顺序
   *
   * 顺序就是匹配优先级，所以「把卡片往上拖」比「打开表单改 sort_no」直观得多。
   *
   * 拖拽的坐标一律换算成**布局坐标**（`(clientY - wrap.top) / zoom`），跟 `boxes`
   * 同一套口径——否则缩到 80% 时插入线会偏。落点是「插到第几格」而不是「换到哪个
   * 位置」：指针越过某张卡的中线就插到它前面，最后一张之后就是末尾。
   */
  const [drag, setDrag] = useState<{ routeId: string; listenerId: string; slot: number } | null>(null)
  const dragRef = useRef<{ routeId: string; listenerId: string; fromIndex: number; slot: number } | null>(
    null,
  )

  /** 某条路由所在的 lane 与它的下标 */
  const laneOf = useCallback(
    (routeId: string) => {
      for (const lane of model.lanes) {
        const i = lane.routes.findIndex((r) => r.id === routeId)
        if (i >= 0) return { lane, index: i }
      }
      return null
    },
    [model],
  )

  /** 指针落在第几个插槽（0..n） */
  const slotAt = useCallback(
    (listenerId: string, y: number) => {
      const lane = model.lanes.find((l) => l.listener.id === listenerId)
      if (!lane) return 0
      for (let i = 0; i < lane.routes.length; i++) {
        const b = boxes[routeKey(lane.routes[i].id)]
        if (!b) continue
        if (y < b.y + b.h / 2) return i
      }
      return lane.routes.length
    },
    [model, boxes],
  )

  const onGripDown =
    (listenerId: string, routeId: string) => (e: React.PointerEvent<HTMLButtonElement>) => {
      // 别让按下冒泡到卡片：那会顺手选中它，还会触发卡片的 pointer 逻辑
      e.stopPropagation()
      e.preventDefault()
      const at = laneOf(routeId)
      if (!at) return
      dragRef.current = { routeId, listenerId, fromIndex: at.index, slot: at.index }
      setDrag({ routeId, listenerId, slot: at.index })
    }

  // 拖动期间在 window 上收事件：把手上虽然能 setPointerCapture，但这里要的是
  // 「指针跑到哪都能算落点」，用 window 监听更直接，也不必让每个把手都带 move/up
  useEffect(() => {
    if (!drag) return
    const wrap = wrapRef.current
    if (!wrap) return

    const move = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d) return
      const y = (e.clientY - wrap.getBoundingClientRect().top) / zoomRef.current
      const slot = slotAt(d.listenerId, y)
      if (slot === d.slot) return
      d.slot = slot
      setDrag({ routeId: d.routeId, listenerId: d.listenerId, slot })
    }

    const finish = (commit: boolean) => {
      const d = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (!d || !commit) return
      const lane = model.lanes.find((l) => l.listener.id === d.listenerId)
      if (!lane) return
      // slot 是「插到第几格」，去掉自己之后要减一
      const to = d.slot > d.fromIndex ? d.slot - 1 : d.slot
      if (to === d.fromIndex) return
      const ids = lane.routes.map((r) => r.id).filter((id) => id !== d.routeId)
      ids.splice(to, 0, d.routeId)
      onReorderRoutes(d.listenerId, ids)
    }

    const up = () => finish(true)
    const cancel = () => finish(false)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(false)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key)
    }
  }, [drag, model, slotAt, onReorderRoutes])

  /** 插入线画在哪：插槽是「卡与卡之间」，所以取目标卡的顶边或最后一张的底边 */
  const dropLine = useMemo(() => {
    if (!drag) return null
    const lane = model.lanes.find((l) => l.listener.id === drag.listenerId)
    if (!lane || lane.routes.length === 0) return null
    const firstBox = boxes[routeKey(lane.routes[0].id)]
    if (!firstBox) return null
    const target = lane.routes[drag.slot]
    const y = target
      ? (boxes[routeKey(target.id)]?.y ?? 0) - 5
      : (boxes[routeKey(lane.routes[lane.routes.length - 1].id)]?.y ?? 0) +
        (boxes[routeKey(lane.routes[lane.routes.length - 1].id)]?.h ?? 0) +
        5
    return { x: firstBox.x, w: firstBox.w, y }
  }, [drag, model, boxes])

  const measureNow = useCallback(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const k = zoomRef.current
    const base = wrap.getBoundingClientRect()
    const next: Record<string, Box> = {}
    let maxX = 0
    let maxY = 0
    wrap.querySelectorAll<HTMLElement>('[data-node]').forEach((el) => {
      const r = el.getBoundingClientRect()
      // zoom 是布局级缩放，rect 已经是放大后的值；除以系数换回布局坐标，
      // 否则缩到 50% 时连线会全部往左上角缩
      const box: Box = {
        x: (r.left - base.left) / k,
        y: (r.top - base.top) / k,
        w: r.width / k,
        h: r.height / k,
      }
      next[el.dataset.node as string] = box
      maxX = Math.max(maxX, box.x + box.w)
      maxY = Math.max(maxY, box.y + box.h)
    })
    // 位置没变就别换对象：换一次就是三十张卡片重渲染，拖窗口时每帧都来一次
    setBoxes((prev) => (sameBoxes(prev, next) ? prev : next))
    // 画布尺寸从节点反推，不读 scrollWidth：它受 zoom 与外层 padding 影响，
    // 反推出来的值在任何缩放下都是同一份。不加余量——SVG 是绝对定位的，
    // 多给 1px 就是白白多出一条横向滚动条
    const w = maxX + 1
    const h = maxY + 1
    setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
  }, [])

  // ResizeObserver 在一帧里可能回调多次（拖窗口、缩放），合并成一次测量
  const measureRaf = useRef(0)
  const measure = useCallback(() => {
    if (measureRaf.current) return
    measureRaf.current = requestAnimationFrame(() => {
      measureRaf.current = 0
      measureNow()
    })
  }, [measureNow])

  const measureView = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    setView({ w: el.clientWidth, h: el.clientHeight })
  }, [])

  useLayoutEffect(() => {
    measureNow()
    measureView()
    const id = requestAnimationFrame(() => {
      measureNow()
      measureView()
    })
    const wrap = wrapRef.current
    const el = scrollRef.current
    const ro = new ResizeObserver(measure)
    const roView = new ResizeObserver(measureView)
    if (wrap) ro.observe(wrap)
    if (el) roView.observe(el)
    void document.fonts?.ready.then(() => measure())
    return () => {
      cancelAnimationFrame(id)
      ro.disconnect()
      roView.disconnect()
    }
  }, [measure, measureNow, measureView, model])

  // zoom 不改变元素自身的布局尺寸，ResizeObserver 不会响，得自己重算一次
  useLayoutEffect(() => {
    zoomRef.current = zoom
    measureNow()
    measureView()
  }, [zoom, measureNow, measureView])

  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current)
      cancelAnimationFrame(measureRaf.current)
    },
    [],
  )

  const onScroll = useCallback(() => {
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      const el = scrollRef.current
      if (el) setScroll({ left: el.scrollLeft, top: el.scrollTop })
    })
  }, [])

  const edges = useMemo(() => {
    return model.links.flatMap((link, i) => {
      const a = boxes[link.from]
      const b = boxes[link.to]
      if (!a || !b) return []
      const x1 = a.x + a.w
      const y1 = a.y + a.h / 2
      const x2 = b.x
      const y2 = b.y + b.h / 2
      const dx = Math.max(18, Math.abs(x2 - x1) / 2)
      return [
        {
          key: `${link.from}->${link.to}`,
          tone: link.tone,
          d: `M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`,
          // 每条线的虚线滚动错开相位（负延迟 = 从周期中间开始），否则整屏一起动
          delay: `${(-((i * 0.47) % 2.6)).toFixed(2)}s`,
        },
      ]
    })
  }, [model, boxes])

  const isSelected = (sel: Selection) => {
    if (!selected || selected.kind !== sel.kind) return false
    if (sel.kind === 'backend' && selected.kind === 'backend') {
      return selected.balancerId === sel.balancerId && selected.index === sel.index
    }
    return 'id' in selected && 'id' in sel && selected.id === sel.id
  }

  const fit = () => {
    const el = scrollRef.current
    if (!el || !size.w) return
    // 只缩不放：内容本来就装得下时「适应」就该是 100%
    setZoom(clampZoom(Math.min(1, el.clientWidth / size.w)))
  }

  const jump = (left: number, top: number) => {
    scrollRef.current?.scrollTo({ left, top, behavior: 'smooth' })
  }

  return (
    <div className="gg">
      <div className="gg-scroll" ref={scrollRef} onScroll={onScroll} onClick={() => onSelect(null)}>
        {/* 缩放必须作用在一个**宽度固定**的 stage 上：直接 zoom 那个流式网格，
            1fr 列会把缩小省下来的宽度吃掉，看起来就是「字变小了、图一点没缩」。
            这里 stage 的宽度取容器宽度（布局 px，不随缩放变），里面的网格再按 100%
            铺满它，于是 zoom 缩放的是整块内容，横向滚动范围也跟着变。 */}
        <div className="gg-stage" style={{ zoom, width: view.w || undefined }}>
          <div className="gg-head">
            <div className="gg-h">
              <span>监听器</span>
              <button className="gg-h-add" onClick={onAddListener} title="新建监听器">
                <IconPlus size={11} />
              </button>
            </div>
            <div className="gg-h">
              <span>路由 · 按顺序匹配，命中即停</span>
            </div>
            <div className="gg-h">
              <span>目标</span>
              <button className="gg-h-add" onClick={onAddBalancer} title="新建负载均衡器">
                <IconPlus size={11} />
              </button>
            </div>
            <div className="gg-h">
              <span>后端</span>
            </div>
          </div>

          <div className={cx('gg-wrap', drag && 'dragging')} ref={wrapRef}>
            {/* 每条边只有一条动画虚线：不画实线、不画箭头，方向感由虚线滚动给出。
                原来「实线+marker 箭头 + 光点」是两层 path，动画光点曾把窗口从 60fps
                拖到 4fps；现在一条 path + 只动 stroke-dashoffset，重绘对象减半。 */}
            <svg className="gg-edges" width={size.w} height={size.h} aria-hidden="true">
              {edges.map((edge) => (
                <path
                  key={edge.key}
                  d={edge.d}
                  className={cx('gg-flow', edge.tone)}
                  style={{ animationDelay: edge.delay }}
                />
              ))}
            </svg>

            {/* 插入线：拖到哪一格就画在哪两卡之间，松手才落库 */}
            {dropLine && (
              <div
                className="gg-dropline"
                style={{ left: dropLine.x, top: dropLine.y, width: dropLine.w }}
                aria-hidden="true"
              />
            )}

            <div className="gg-grid" style={{ gridTemplateRows: `repeat(${model.rows}, auto)` }}>
              {model.lanes.map((lane, laneIndex) => {
                const shadowedRows = lane.routes.map((_, i) => isShadowed(lane.routes, i))
                return (
                  <div
                    key={lane.listener.id}
                    className="gg-lane-slot"
                    style={{ display: 'contents' }}
                  >
                    <div
                      className="gg-cell gg-cell-listener"
                      style={{ gridRow: `${lane.startRow} / span ${lane.rowCount}`, gridColumn: 1 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <ListenerNode
                        lane={lane}
                        selected={isSelected({ kind: 'listener', id: lane.listener.id })}
                        clipboardName={clipboardName}
                        onSelect={() => onSelect({ kind: 'listener', id: lane.listener.id })}
                        onToggle={() => onToggleListener(lane.listener)}
                        onEdit={() => onEdit({ kind: 'listener', id: lane.listener.id })}
                        onDelete={() => onDelete({ kind: 'listener', id: lane.listener.id })}
                        onPaste={() => onPasteRoute(lane.listener.id)}
                      />
                    </div>

                    {lane.routes.length === 0 && (
                      <div
                        className="gg-empty"
                        style={{ gridRow: lane.startRow, gridColumn: 2 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        还没有路由，点左侧监听器出线上的「+」新建
                      </div>
                    )}

                    {lane.routes.map((route, i) => (
                      <div
                        key={route.id}
                        className="gg-cell"
                        style={{ gridRow: lane.startRow + i, gridColumn: 2 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <RouteNode
                          route={route}
                          index={i}
                          shadowed={shadowedRows[i]}
                          selected={isSelected({ kind: 'route', id: route.id })}
                          onSelect={() => onSelect({ kind: 'route', id: route.id })}
                          onToggle={() => onToggleRoute(route)}
                          onEdit={() => onEdit({ kind: 'route', id: route.id })}
                          onDelete={() => onDelete({ kind: 'route', id: route.id })}
                          onCopy={() => onCopyRoute(route)}
                          onAddTarget={(at) => onAddTarget(route, at)}
                          onMove={(delta) => onMoveRoute(route, delta)}
                          onGripDown={(e) => onGripDown(lane.listener.id, route.id)(e)}
                          dragging={drag?.routeId === route.id}
                          first={i === 0}
                          last={i === lane.routes.length - 1}
                        />
                      </div>
                    ))}

                    {laneIndex < model.lanes.length - 1 && (
                      <div
                        className="gg-spacer"
                        style={{ gridRow: lane.startRow + lane.rowCount, gridColumn: '1 / -1' }}
                      />
                    )}
                  </div>
                )
              })}

              {model.targets.map((slot) => (
                <div
                  key={slot.key}
                  className="gg-cell"
                  style={{ gridRow: slot.row, gridColumn: 3 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <TargetNode
                    slot={slot}
                    selected={isSelected(
                      slot.kind === 'lb' && slot.balancer
                        ? { kind: 'balancer', id: slot.balancer.id }
                        : { kind: 'route', id: slot.route.id },
                    )}
                    onSelect={() =>
                      onSelect(
                        slot.kind === 'lb' && slot.balancer
                          ? { kind: 'balancer', id: slot.balancer.id }
                          : { kind: 'route', id: slot.route.id },
                      )
                    }
                    onToggle={() => slot.balancer && onToggleBalancer(slot.balancer)}
                    onEdit={() =>
                      onEdit(
                        slot.kind === 'lb' && slot.balancer
                          ? { kind: 'balancer', id: slot.balancer.id }
                          : { kind: 'route', id: slot.route.id },
                      )
                    }
                    onDelete={
                      slot.kind === 'lb' && slot.balancer
                        ? () => onDelete({ kind: 'balancer', id: slot.balancer!.id })
                        : undefined
                    }
                    staticRoot={staticRoot}
                  />
                </div>
              ))}

              {model.targets.map((slot) =>
                slot.kind === 'lb' && slot.balancer && slot.backends.length > 0 ? (
                  <div
                    key={`be-${slot.key}`}
                    className="gg-cell gg-backends"
                    style={{ gridRow: slot.row, gridColumn: 4 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {slot.backends.map((addr, i) => (
                      <BackendNode
                        key={addr + i}
                        balancerId={slot.balancer!.id}
                        index={i}
                        addr={addr}
                        selected={isSelected({
                          kind: 'backend',
                          balancerId: slot.balancer!.id,
                          index: i,
                        })}
                        onSelect={() =>
                          onSelect({ kind: 'backend', balancerId: slot.balancer!.id, index: i })
                        }
                        onEdit={() => onEdit({ kind: 'balancer', id: slot.balancer!.id })}
                      />
                    ))}
                  </div>
                ) : null,
              )}
            </div>

            {/* 「+」长在监听器出线的节点上：它是「这个监听器下再加一条路由」的最短路径 */}
            {model.lanes.map((lane) => {
              const box = boxes[listenerKey(lane.listener.id)]
              if (!box) return null
              return (
                <button
                  key={`add-${lane.listener.id}`}
                  className="gg-add"
                  style={{ left: box.x + box.w + 9, top: box.y + box.h / 2 - 9 }}
                  title="在该监听器下新建路由"
                  onClick={(e) => {
                    e.stopPropagation()
                    onAddRoute(lane.listener.id)
                  }}
                >
                  <IconPlus size={11} />
                </button>
              )
            })}
          </div>
        </div>
      </div>

      <div className="gg-dock">
        {mapOpen && mapAvailable && (
          <Minimap
            boxes={boxes}
            size={size}
            view={view}
            scroll={scroll}
            zoom={zoom}
            onJump={jump}
            onHide={() => setMapOpen(false)}
          />
        )}
        <div className="gg-zoomctl">
          <button onClick={() => setZoom((k) => clampZoom(k - 0.1))} title="缩小">
            <IconMinus size={11} />
          </button>
          <button className="pct" onClick={() => setZoom(1)} title="回到 100%">
            {Math.round(zoom * 100)}%
          </button>
          <button onClick={() => setZoom((k) => clampZoom(k + 0.1))} title="放大">
            <IconPlus size={11} />
          </button>
          <span className="sep" />
          <button onClick={fit} title="缩到能看见整张图">
            <IconFit size={11} />
          </button>
          {mapAvailable && (
            <button
              className={cx(mapOpen && 'on')}
              onClick={() => setMapOpen((v) => !v)}
              title={mapOpen ? '收起预览图' : '展开预览图'}
            >
              <IconMap size={11} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
