/**
 * 桌面外壳的状态：开着的窗口、焦点、Dock 固定项与临时栏、编辑态、启动台。
 *
 * 为什么不用 react-router：这一版是一个**桌面**，不是文档站。窗口的开/关/最小化
 * 是内存状态（关掉就没了），URL 里塞不下「三个窗口叠在一起、哪个在最上面」这种
 * 信息；硬塞进去只会让地址栏和屏幕对不上。真正需要可分享的是「哪个实例的哪个标签」，
 * 那属于窗口内部状态，由网关窗口自己记。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  APP_MAP,
  APPS,
  DEFAULT_PINNED,
  isDirectoryAuthoritative,
  useRegistryVersion,
} from '../apps/meta'
import { readSession } from '../lib/auth-core'
import {
  reconcilePinned,
  readPinPreference,
  writePinPreference,
  pinStorageKey,
  type PinPreference,
} from './dockPins'
import { recordAppOpen } from '../lib/app-usage'
import { clearNav, gotoWindowPath, resetNav } from './navigation'
import { allowWindowClose, clearWindowCloseGuard } from './closeGuard'
import { cancelOcclusion, recomputeOcclusion } from './occlusion'
import { publishWindows } from './window-store'

export interface WinState {
  id: string
  x: number
  y: number
  w: number
  h: number
  min: boolean
  max: boolean
  z: number
  /**
   * 退场相位：`closing` / `minimizing` / `ejecting`。
   *
   * 窗口不是「点了就消失」：先在屏幕上把 CSS 动画演完，定时器到点才真正卸载
   * （close / eject）或落到 `min` 被 `display:none` 藏起来（minimize）。入场不占这个字段——
   * `.window.open` 常驻一条 `winIn`，挂载和被还原时浏览器都会重放一次。
   *
   * `ejecting` 是「在新页面打开」的收尾：和 `closing` 一样会卸载，只是动画朝向
   * 窗口右上角（浏览器的标签栏），读起来是「被新标签页吸走」而不是「被关掉」。
   */
  anim?: 'closing' | 'minimizing' | 'ejecting'
}

/**
 * 临时栏的一项：开着但没固定的应用，或者最近关掉、还留在栏里的应用。
 * `closedAt` 是关闭序号，只为「超过 3 个时挤掉最早关的那个」排序用；开着时为 null。
 */
export interface TempDockItem {
  id: string
  closedAt: number | null
}

/** 临时栏最多留住几个「已经关掉」的应用 */
const TEMP_KEEP = 3

interface ShellApi {
  wins: WinState[]
  focusId: string | null
  /** 子应用回报的动态标题；没有回报时窗口沿用 APP_MAP 里的名字 */
  titles: Record<string, string>
  setWinTitle: (id: string, title: string) => void
  /**
   * 子应用当前所在的路由（窗口内部路由，不是宿主地址栏）。
   *
   * 只服务窗口标题栏的「在新页面打开」：那个按钮要把窗口里的应用还原成它在
   * 浏览器里的独立地址，如果只开 base 就会把用户从「报警规则详情」丢回首页。
   * 和 titles 一样按 app.id 记（一个应用只有一扇窗）。
   */
  paths: Record<string, string>
  setWinPath: (id: string, path: string) => void
  /** 每个应用本次打开时希望落在的初始路由；不填用 meta 里的 route */
  routes: Record<string, string>
  openApp: (id: string, route?: string) => void
  /**
   * 跳到应用内某个子页。窗没开就等价于 `openApp(id, route)`；已经开着就原地跳，
   * 保留窗口位置与其它窗口——待办点一条任务不该把桌面重排一遍。
   */
  navigateWin: (id: string, route: string) => void
  closeWin: (id: string) => void
  /**
   * 「在新页面打开」之后收尾：演完「被吸走」的退场再卸载（见 ejecting 相位）。
   * `onDone` 在动画结束时调用一次，真正打开新标签页；返回 `false` 表示被浏览器
   * 拦截，此时撤销退场、把窗口留在桌面。
   */
  ejectWin: (id: string, onDone?: () => boolean | void) => void
  minimizeWin: (id: string) => void
  /**
   * 还原并置顶（Dock 菜单的「显示 / 显示所有窗口」）。
   *
   * 和 `openApp` 的区别只有一个但很关键：**不计一次打开**。从 Dock 上把收起来的
   * 窗口捞回来不是「又开了一次应用」，次数排序不该被这个动作带偏；也不做新开窗
   * 那一套（放位置、进临时栏、重置历史）。
   */
  showWin: (id: string) => void
  /** 回到桌面：把所有开着的窗口收起来，再点一次还原（Dock 上的「回到桌面」） */
  toggleDesktop: () => void
  toggleMax: (id: string) => void
  focusWin: (id: string) => void
  moveWin: (id: string, x: number, y: number) => void
  resizeWin: (id: string, geo: { x: number; y: number; w: number; h: number }) => void
  pinned: string[]
  togglePin: (id: string) => void
  /** 拖拽重排固定栏：把 `id` 挪到第 `to` 位（越界会被 clamp） */
  movePin: (id: string, to: number) => void
  /** 临时栏：开着但没固定的 + 最近关掉还没被挤掉的，按进栏顺序排 */
  temp: TempDockItem[]
  editing: boolean
  /** 返回 false 表示未保存检查取消了退出；切到编辑态总是返回 true。 */
  setEditing: (v: boolean) => boolean
  launchpad: boolean
  setLaunchpad: (v: boolean) => void
}

/**
 * 只包含稳定回调的那一半 API。
 *
 * 独立成另一个 context 是为了让「只调动作、不读状态」的组件（窗口、桌面组件）
 * 不被 `wins/titles` 的高频更新带着重渲染：拖窗口、切焦点都会换掉 `ShellContext`
 * 的值，但这里的每个方法都是 `useCallback` 的稳定引用，永远不会变。
 */
type ShellActionKey =
  | 'setWinTitle'
  | 'setWinPath'
  | 'openApp'
  | 'navigateWin'
  | 'closeWin'
  | 'ejectWin'
  | 'minimizeWin'
  | 'showWin'
  | 'toggleDesktop'
  | 'toggleMax'
  | 'focusWin'
  | 'moveWin'
  | 'resizeWin'
  | 'togglePin'
  | 'movePin'
  | 'setEditing'
  | 'setLaunchpad'

export type ShellActions = Pick<ShellApi, ShellActionKey>

const ShellContext = createContext<ShellApi | null>(null)
const ShellActionsContext = createContext<ShellActions | null>(null)
/**
 * 只装「开窗时指定的初始路由」。
 *
 * 联邦入口要在挂载时读一次它（调用方指定某个应用的子页时），但它不该
 * 为此订阅整份 ShellContext：wins 在聚焦、改大小时每帧都换，而 federated 窗口里
 * 跑的是整棵远程应用，跟着重渲染一次就是几百个组件。routes 只在带 route 开窗时
 * 才变，单独一层 context 让这些远程应用彻底不参与外壳的高频更新。
 */
const ShellRoutesContext = createContext<Record<string, string> | null>(null)

/**
 * 低变化频率的面板开关与固定栏：`pinned` / `editing` / `launchpad`。
 *
 * 只有用户显式操作才会变，切焦点、拖窗口、开关窗都不会。之前「系统设置」
 * 窗口直接用 `useShell()`，于是每次聚焦都跟着整份 ShellContext 重渲染一遍——
 * 它自己就是一棵几百个节点的表单树，实测 60 次聚焦切出 6 秒脚本时间，
 * 而且 `.win-body` 里 270 次 DOM 变更全部来自它。给它一条窄链路就够了。
 */
interface ShellUi {
  pinned: string[]
  togglePin: (id: string) => void
  movePin: (id: string, to: number) => void
  editing: boolean
  /** 返回 false 表示未保存检查取消了退出；切到编辑态总是返回 true。 */
  setEditing: (v: boolean) => boolean
  launchpad: boolean
  setLaunchpad: (v: boolean) => void
}

const ShellUiContext = createContext<ShellUi | null>(null)

const PIN_KEY = 'uiam-dock-pinned'
/** 旧版本把固定项存在全局 key；首次按账号迁移后不再使用。 */
const LEGACY_PIN_KEY = PIN_KEY
const GEO_KEY = 'uiam-win-geo'

function currentUserKey(): string {
  return readSession()?.userId?.trim() || 'anonymous'
}

function storageKey(): string {
  return pinStorageKey(PIN_KEY, currentUserKey())
}

function loadPinPreference(): PinPreference {
  const key = storageKey()
  const stored = readPinPreference(localStorage, key)
  if (stored) return stored

  const legacy = readPinPreference(localStorage, LEGACY_PIN_KEY)
  if (legacy) {
    // 故障版本会在未登录 401 后把旧全局 key 写成 []。空数组无法证明是用户
    // 主动清空，迁移时恢复默认；非空顺序保留，之后不再跨账号共用。
    const migrated = {
      ids: legacy.ids.length > 0 ? legacy.ids : DEFAULT_PINNED.slice(),
      catalog: [],
    }
    writePinPreference(localStorage, key, migrated)
    try {
      localStorage.removeItem(LEGACY_PIN_KEY)
    } catch {
      // 忽略清理失败；新 key 优先生效。
    }
    return migrated
  }
  return { ids: DEFAULT_PINNED.slice(), catalog: [] }
}

function visiblePinned(ids: string[]): string[] {
  return ids.filter((id) => APP_MAP[id])
}

/**
 * 退出桌面前的可取消检查。Desktop 在这里确认角色/默认布局的未保存草稿；
 * 菜单栏、设置页、Esc 和“完成”都经过同一个 setEditing(false)，不会绕开。
 */
export const BEFORE_STOP_EDITING_EVENT = 'uiam-before-stop-editing'

/** 和 `Window.tsx` 里的下限保持一致，否则存下来的值再读回来会被这里放大/缩小一次 */
const MIN_W = 460
const MIN_H = 280
const MIN_Y = 26

/** 和 index.css 里 winOut / winMin 的时长对齐，多留一帧再收尾 */
const CLOSE_MS = 190
const MINIMIZE_MS = 200
/** 和 winEject 对齐：比关窗略长一点，才有「被吸走」的过程感 */
const EJECT_MS = 240

type Geo = { x: number; y: number; w: number; h: number }

/**
 * 每个应用上次关掉时的窗口几何。
 *
 * 只记「用户亲手调过」的：拖标题栏、拖把手。最大化 / 最小化不参与——它们的
 * `w/h` 本来就没变（`.window.max` 是 CSS 铺满，不动 state），记下来反而是对的。
 */
function loadGeo(): Record<string, Geo> {
  try {
    const raw = localStorage.getItem(GEO_KEY)
    if (!raw) return {}
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object') return {}
    const out: Record<string, Geo> = {}
    for (const [id, g] of Object.entries(obj as Record<string, unknown>)) {
      if (!APP_MAP[id] || !g || typeof g !== 'object') continue
      const { x, y, w, h } = g as Geo
      if ([x, y, w, h].some((n) => typeof n !== 'number' || !Number.isFinite(n))) continue
      // 系统设置改版后默认尺寸从 760×560 提到 980×640。老用户存下来的正是旧默认值，
      // 直接沿用会一直开在窄档、新布局等于只对他们降级；其余手调过的尺寸不动。
      if (id === 'settings' && w === 760 && h === 560) {
        out[id] = { x, y, w: 980, h: 640 }
        continue
      }
      out[id] = { x, y, w, h }
    }
    return out
  } catch {
    return {}
  }
}

/**
 * 把记住的几何按**当前**视口收一遍。
 *
 * 上次在 27 寸屏上拉到 2200 宽，换到笔记本再打开就会有一半在屏幕外；
 * 收完至少要保证标题栏（含交通灯）能点到，所以纵向 y 卡在 26、横向留 120。
 */
function clampGeo(g: Geo): Geo {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const w = Math.min(Math.max(g.w, MIN_W), Math.max(MIN_W, vw - 70))
  const h = Math.min(Math.max(g.h, MIN_H), Math.max(MIN_H, vh - 110))
  // 宽高已经收进视口了，位置就按「整窗留在屏幕里」收——比拖拽时那套「留 120px
  // 够得着」更严一点：恢复几何时不该出现「右边缘在屏幕外」的窗口
  return {
    w,
    h,
    x: Math.min(Math.max(g.x, 120 - w), Math.max(120 - w, vw - w - 10)),
    y: Math.min(Math.max(g.y, MIN_Y), Math.max(MIN_Y, vh - h - 10)),
  }
}

/** 临时栏最多留住 3 个「已经关掉」的应用，超了就挤掉最早关的那个 */
function trimTemp(items: TempDockItem[]): TempDockItem[] {
  const closed = items.filter((i) => i.closedAt !== null)
  if (closed.length <= TEMP_KEEP) return items
  const drop = new Set(
    closed
      .slice()
      .sort((a, b) => (a.closedAt as number) - (b.closedAt as number))
      .slice(0, closed.length - TEMP_KEEP)
      .map((i) => i.id),
  )
  return items.filter((i) => !drop.has(i.id))
}

/**
 * 开窗几何：有记录就用记录（按视口收），没有就对齐原型的「居中 + 级联偏移」。
 */
function placeWindow(id: string, cascade: number, saved?: Geo) {
  if (saved) return clampGeo(saved)
  const app = APP_MAP[id]
  const vw = window.innerWidth
  const vh = window.innerHeight
  const w = Math.min(app?.w ?? 900, vw - 70)
  const h = Math.min(app?.h ?? 600, vh - 110)
  const off = (cascade % 5) * 24
  const x = Math.max(30, (vw - w) / 2 - 50 + off)
  const y = Math.max(38, (vh - h) / 2 - 40 + off)
  return { x, y, w, h }
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const [wins, setWins] = useState<WinState[]>([])
  const [focusId, setFocusId] = useState<string | null>(null)
  /** `focusId` 的镜像：点窗口内容时每次都会冒泡到 `focusWin`，同步读不到最新焦点 */
  const focusRef = useRef<string | null>(focusId)
  focusRef.current = focusId
  const [titles, setTitles] = useState<Record<string, string>>({})
  const [paths, setPaths] = useState<Record<string, string>>({})
  const [routes, setRoutes] = useState<Record<string, string>>({})
  const [pinPref, setPinPref] = useState<PinPreference>(loadPinPreference)
  const pinPrefRef = useRef(pinPref)
  pinPrefRef.current = pinPref
  const [pinned, setPinned] = useState<string[]>(() => visiblePinned(pinPref.ids))
  const [temp, setTemp] = useState<TempDockItem[]>([])
  /** `pinned` 的镜像：`openApp` / `closeWin` 的 setState 回调里读不到最新的 pinned */
  const pinnedRef = useRef(pinned)
  pinnedRef.current = pinned
  /** 关闭序号，只用于临时栏的先进先出淘汰 */
  const closeSeq = useRef(0)
  const [editing, setEditingState] = useState(false)
  const editingRef = useRef(false)
  const setEditing = useCallback((next: boolean) => {
    if (!next && editingRef.current) {
      const allowed = window.dispatchEvent(
        new CustomEvent(BEFORE_STOP_EDITING_EVENT, { cancelable: true }),
      )
      if (!allowed) return false
    }
    editingRef.current = next
    setEditingState(next)
    return true
  }, [])
  const [launchpad, setLaunchpad] = useState(false)
  const zRef = useRef(100)
  const cascadeRef = useRef(0)
  /** 已落盘的几何，开窗时查它；同时当作「防抖写盘」的缓冲区 */
  const geoRef = useRef<Record<string, Geo>>(loadGeo())
  const geoTimer = useRef(0)
  /** `wins` 的镜像：`moveWin` / `resizeWin` 要算钳制后的值再存，不能读 setState 里的 prev */
  const winsRef = useRef<WinState[]>([])
  winsRef.current = wins
  /** 「回到桌面」收起时那一刻还可见的窗口；只还原这批，用户自己最小化的不动 */
  const deskHidden = useRef<string[]>([])

  // 注册表变化时只改变“可见的固定项”，不立即从偏好里删除未授权 id。
  // 目录失败会临时清空 APP_MAP；若此时写回，就会把用户的固定选择永久抹掉。
  const registryVersion = useRegistryVersion()
  const catalogSignature = APPS.map((app) => app.id).join('\n')
  useEffect(() => {
    const available = APPS.map((app) => app.id)
    // 只有成功目录才提供授权基线；首次内置清单和失败空表都只做可见性过滤。
    const authoritative = isDirectoryAuthoritative()
    const previous = pinPrefRef.current
    const catalog = authoritative ? available : previous.catalog
    const next = reconcilePinned(previous, { available, catalog }, DEFAULT_PINNED)
    const changed =
      next.ids.length !== previous.ids.length ||
      next.ids.some((id, index) => id !== previous.ids[index]) ||
      next.catalog.length !== previous.catalog.length ||
      next.catalog.some((id, index) => id !== previous.catalog[index])
    if (changed) {
      pinPrefRef.current = next
      setPinPref(next)
      if (authoritative) writePinPreference(localStorage, storageKey(), next)
    }
    setPinned(visiblePinned(next.ids))
    setWins((prev) => prev.filter((win) => Boolean(APP_MAP[win.id])))
    // catalogSignature 在应用增删时变化；registryVersion 同时覆盖目录失败/恢复。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registryVersion, catalogSignature])

  /**
   * 退场定时器：窗口在演关窗 / 最小化的动画时才转，到点才真正卸载或藏起来。
   * 重开同一个应用必须先取消，否则刚被拉起来又会被那条旧定时器关掉。
   */
  const animTimers = useRef<Record<string, number>>({})
  /**
   * 「被吸走」的窗口各自挂着一个待执行的开页动作。动画被打断（点回窗口、又点了
   * 一次 Dock）时也要兑现这次意图，不能因为窗口没卸载就悄悄丢掉。
   */
  const ejectReveals = useRef<Record<string, () => boolean | void>>({})
  /** 返回 `false` 表示新页面被拦截，调用方据此撤销退场 */
  const finishEject = useCallback((id: string): boolean => {
    const reveal = ejectReveals.current[id]
    if (!reveal) return true
    delete ejectReveals.current[id]
    try {
      return reveal() !== false
    } catch {
      return false
    }
  }, [])
  const cancelAnim = useCallback(
    (id: string) => {
      const t = animTimers.current[id]
      if (t) {
        window.clearTimeout(t)
        delete animTimers.current[id]
      }
      // 动画被别的操作打断时，占住的那个标签页仍要导航到目标地址
      finishEject(id)
    },
    [finishEject],
  )

  /** 拖拽是每帧都来的，攒 400ms 再写一次 localStorage，别每帧同步序列化一遍 */
  const saveGeo = useCallback((id: string, geo: Geo) => {
    geoRef.current = { ...geoRef.current, [id]: geo }
    window.clearTimeout(geoTimer.current)
    geoTimer.current = window.setTimeout(() => {
      try {
        localStorage.setItem(GEO_KEY, JSON.stringify(geoRef.current))
      } catch {
        // 存不下就只在本次会话里生效
      }
    }, 400)
  }, [])

  useEffect(
    () => () => {
      window.clearTimeout(geoTimer.current)
      Object.values(animTimers.current).forEach((t) => window.clearTimeout(t))
      // 壳层卸载时也要把还没放出来的标签页导航掉，别留空白页
      const pending = Object.values(ejectReveals.current)
      ejectReveals.current = {}
      pending.forEach((reveal) => {
        try {
          reveal()
        } catch {
          // 关掉了标签页，忽略即可
        }
      })
      cancelOcclusion()
    },
    [],
  )

  /**
   * 遮挡关系随窗口位置 / 尺寸 / 层叠变化。重算本身有 120ms 防抖，拖窗口时
   * 不会每帧都翻——松手稳定后才切 Activity，联邦应用的 effect 才不会反复挂载。
   */
  useEffect(() => {
    recomputeOcclusion(wins)
  }, [wins])

  /**
   * 最大化窗口的矩形是按视口算的（见 occlusion.ts rectOf），换分辨率 / 拉窗口
   * 大小后遮挡关系可能变，但 wins 本身不会动，得单独补一次重算。
   */
  useEffect(() => {
    const onResize = () => recomputeOcclusion(winsRef.current)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /**
   * 把每扇窗自己的快照发布出去。WindowFrame 只订阅自己那一份，焦点切换 /
   * 拖拽时不会让别的联邦窗跟着重渲。titles/paths/focusId 也在依赖里，
   * 子应用回报标题或路由时同样只影响对应那扇窗。
   *
   * 用 layout effect 发布：窗口刚开的那一帧，WindowFrame 已经在渲染里读过一次
   * store 了（那时还没发布，只能渲染成隐藏占位）。放到 paint 之前同步补一次，
   * 才不会有「窗口先空一帧再出现」的闪。
   */
  useLayoutEffect(() => {
    publishWindows(wins, focusId, titles, paths)
  }, [wins, focusId, titles, paths])

  const focusWin = useCallback(
    (id: string) => {
      // 窗口根节点的 onPointerDown 会在每次点击窗内内容时触发（包括联邦应用内部
      // 的每一次点击、iframe 里的点击）。已经是焦点且 z 最高时直接返回，省掉
      // 一遍 wins 数组重建 + 整棵桌面的重渲染——这是多窗口时最频繁的一次更新。
      const cur = winsRef.current.find((w) => w.id === id)
      if (cur && focusRef.current === id && cur.z === zRef.current && !cur.min && !cur.anim) {
        return
      }
      // 退场动画进行中被点到：这条命续上，作废的定时器不能再把它关掉
      cancelAnim(id)
      zRef.current += 1
      const z = zRef.current
      setWins((prev) => prev.map((w) => (w.id === id ? { ...w, z, min: false, anim: undefined } : w)))
      setFocusId(id)
    },
    [cancelAnim],
  )

  const setWinTitle = useCallback((id: string, title: string) => {
    setTitles((prev) => (prev[id] === title ? prev : { ...prev, [id]: title }))
  }, [])

  /** 路由回报可能和上一条重复（子应用重渲染就会报），同值直接丢弃，免得白刷一遍桌面 */
  const setWinPath = useCallback((id: string, path: string) => {
    setPaths((prev) => (prev[id] === path ? prev : { ...prev, [id]: path }))
  }, [])

  const openApp = useCallback((id: string, route?: string) => {
    const app = APP_MAP[id]
    if (!app) return
    // 所有入口都从这里进，使用次数只在这里记一次；排序因此跟 Dock/启动台/卡片无关
    recordAppOpen(id)
    // 新页面模式不占桌面窗口：直接给浏览器，Dock 上也不留运行点
    if (app.mode === 'external' && app.url) {
      window.open(app.url, '_blank', 'noopener,noreferrer')
      setLaunchpad(false)
      return
    }
    // 指定初始路由时（如从快捷入口直达某个应用的子页）记下来，供联邦入口
    // 挂载时用；已经开着的窗口不重置，避免打断用户当前所在页面。
    if (route) {
      setRoutes((prev) => ({ ...prev, [id]: route }))
    }
    zRef.current += 1
    const z = zRef.current
    cancelAnim(id)
    // 新开一扇窗才重置前进 / 后退历史；已经开着的窗口保留用户当前所在页面
    if (!winsRef.current.some((w) => w.id === id)) {
      resetNav(id, route ?? app.route ?? '/')
    }
    // 没固定的应用进临时栏；从「最近关掉」里重新拉起来的，位置不变，
    // 只把 closedAt 清掉——图标不会在栏里跳一下
    if (!pinnedRef.current.includes(id)) {
      setTemp((prev) => {
        const hit = prev.find((i) => i.id === id)
        if (!hit) return [...prev, { id, closedAt: null }]
        if (hit.closedAt === null) return prev
        return prev.map((i) => (i.id === id ? { ...i, closedAt: null } : i))
      })
    }
    setWins((prev) => {
      // 已经开着（可能被最小化了）：抬到最前并还原，不能只是「focus」——
      // 最小化的窗口还挂在 DOM 上，不把 min 清掉，点 Dock 会像没反应。
      // `anim` 也要清：正演着关窗/最小化又点了 Dock，这条命得续上，旧定时器作废
      if (prev.some((w) => w.id === id)) {
        return prev.map((w) => (w.id === id ? { ...w, min: false, z, anim: undefined } : w))
      }
      const geo = placeWindow(id, cascadeRef.current++, geoRef.current[id])
      return [...prev, { id, ...geo, min: false, max: false, z }]
    })
    setFocusId(id)
    setLaunchpad(false)
  }, [cancelAnim, recordAppOpen, resetNav, setLaunchpad, setRoutes, setTemp])

  /**
   * 跳到应用内某个子页。
   *
   * `openApp` 对已经开着的窗口刻意不重置页面（免得打断用户），但「点一条待办」要的
   * 恰恰是跳过去，所以这里多走一步：先按常规开窗 / 抬到最前，窗已在则让适配器原地
   * 跳转；适配器还没挂上（窗口刚开、模块还在加载）就靠 `routes` 里的入口路径生效。
   */
  const navigateWin = useCallback(
    (id: string, route: string) => {
      if (!APP_MAP[id]) return
      openApp(id, route)
      if (!winsRef.current.some((w) => w.id === id)) return
      if (!gotoWindowPath(id, route)) resetNav(id, route)
    },
    [openApp, resetNav],
  )

  /** 真正把窗口从桌面上拿掉（含标题与 Dock 收尾），关窗动画结束后才由定时器调用 */
  const unmountWin = useCallback((id: string) => {
    clearNav(id)
    clearWindowCloseGuard(id)
    setWins((prev) => prev.filter((w) => w.id !== id))
    setTitles((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
    setPaths((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
    // 关掉不等于从 Dock 上消失：留在临时栏里，攒够 TEMP_KEEP 个之后先进先出地挤掉
    setTemp((prev) => {
      if (!prev.some((i) => i.id === id)) return prev
      closeSeq.current += 1
      const seq = closeSeq.current
      return trimTemp(prev.map((i) => (i.id === id ? { ...i, closedAt: seq } : i)))
    })
  }, [])

  /**
   * 关窗：先挂上 `closing` 让它演完 190ms 的退场，再卸载。
   * 焦点立刻交回桌面，不必等动画——否则这 190ms 里点别的窗口会被旧焦点抢回来。
   */
  const closeWin = useCallback(
    (id: string) => {
      const cur = winsRef.current.find((w) => w.id === id)
      if (!cur) return
      // 已经在退场：别把这条动画从头再排一遍
      if (cur.anim === 'closing') return
      // 有未保存的草稿：由窗口自己弹确认，确认后它会再调一次 closeWin
      if (!allowWindowClose(id)) return
      cancelAnim(id)
      setWins((prev) => prev.map((w) => (w.id === id ? { ...w, anim: 'closing' } : w)))
      setFocusId((cur) => (cur === id ? null : cur))
      animTimers.current[id] = window.setTimeout(() => {
        delete animTimers.current[id]
        unmountWin(id)
      }, CLOSE_MS)
    },
    [cancelAnim, unmountWin],
  )

  /**
   * 「在新页面打开」的收尾：窗口不是被关掉，而是被新标签页吸走。
   *
   * 和 `closeWin` 只差动画相位和时长，卸载路径完全一样——Dock 上仍会留成
   * 「最近关掉」的临时项，用户想回来点一下就有。
   *
   * `onDone` 挂在动画末尾，这里才真正 `window.open`：旧窗得以在前台把退场演完，
   * 新页面随后出现。若浏览器把弹窗拦了（返回 false），撤销退场并把窗口置回前台，
   * 用户不会「旧窗没了、新页也没开」。
   */
  const ejectWin = useCallback(
    (id: string, onDone?: () => boolean | void) => {
      const cur = winsRef.current.find((w) => w.id === id)
      if (!cur) return
      // 已经在演「被吸走」：不用重排动画，直接兑现这次的开页意图
      // （reveal 自己幂等，重复调用不会开出第二个标签页）
      if (cur.anim === 'ejecting') {
        onDone?.()
        return
      }
      cancelAnim(id)
      if (onDone) ejectReveals.current[id] = onDone
      setWins((prev) => prev.map((w) => (w.id === id ? { ...w, anim: 'ejecting' } : w)))
      setFocusId((cur) => (cur === id ? null : cur))
      animTimers.current[id] = window.setTimeout(() => {
        delete animTimers.current[id]
        if (finishEject(id)) {
          unmountWin(id)
        } else {
          // 弹窗被拦截：动画回退，窗口留在桌面并重新置顶
          setWins((prev) => prev.map((w) => (w.id === id ? { ...w, anim: undefined } : w)))
          focusWin(id)
        }
      }, EJECT_MS)
    },
    [cancelAnim, finishEject, focusWin, unmountWin],
  )

  /**
   * 最小化：同样先演「往 Dock 收下去」的 200ms，到点才置 `min`（`display:none`）。
   * 只在那里落 `min`，是为了窗口全程留在 DOM 里，动画才有东西可动。
   */
  const minimizeWin = useCallback(
    (id: string) => {
      const cur = winsRef.current.find((w) => w.id === id)
      if (!cur || cur.min) return
      // 关窗退场途中又点最小化：让关窗那条路走完，不切动画
      if (cur.anim === 'closing') return
      if (cur.anim === 'minimizing') return
      cancelAnim(id)
      setWins((prev) => prev.map((w) => (w.id === id ? { ...w, anim: 'minimizing' } : w)))
      setFocusId((cur) => (cur === id ? null : cur))
      animTimers.current[id] = window.setTimeout(() => {
        delete animTimers.current[id]
        setWins((prev) => prev.map((w) => (w.id === id ? { ...w, min: true, anim: undefined } : w)))
      }, MINIMIZE_MS)
    },
    [cancelAnim],
  )

  /**
   * 显示 / 还原：把收起来的窗口拿回前台（Dock 菜单的「显示」与「显示所有窗口」）。
   *
   * 和 `openApp` 的差别只有一条：**不计一次打开**——从 Dock 菜单把窗口捞回来不是
   * 又开了一次应用，快捷应用卡按次数排序不该被它带偏；也不做新开窗那一套
   * （放位置、进临时栏、重置历史）。窗口本来就在前台时，结果只是抬到最上。
   */
  const showWin = useCallback(
    (id: string) => {
      const cur = winsRef.current.find((w) => w.id === id)
      if (!cur) return
      // 正在演最小化 / 关窗 / 被吸走：那条命续上，旧定时器作废
      cancelAnim(id)
      zRef.current += 1
      const z = zRef.current
      setWins((prev) =>
        prev.map((w) => (w.id === id ? { ...w, min: false, anim: undefined, z } : w)),
      )
      setFocusId(id)
    },
    [cancelAnim],
  )

  /**
   * 回到桌面：一个动作、两种方向。
   *
   * 还有窗口露在外面 → 全部收起来，并记下「这一刻可见的是哪几个」；已经全部收着 →
   * 只把上一次收起来的还原回来。用快照而不是「还原所有最小化的窗口」，是因为
   * 用户自己按最小化收掉的窗口不该被这个按钮顺手捞出来。
   */
  const toggleDesktop = useCallback(() => {
    const visible = winsRef.current.filter((w) => !w.min)
    if (visible.length > 0) {
      deskHidden.current = visible.map((w) => w.id)
      // 一键收起不做逐窗动画：几扇窗一起往 Dock 里掉会很吵，直接落成 `min`
      visible.forEach((w) => cancelAnim(w.id))
      setWins((prev) => prev.map((w) => (w.min ? w : { ...w, min: true, anim: undefined })))
      setFocusId(null)
      setLaunchpad(false)
      return
    }
    const ids = new Set(deskHidden.current)
    if (ids.size === 0) return
    deskHidden.current = []
    // 还原后把原来最上面那扇抬到最前，和「从 Dock 点开」同一个手感
    const top = winsRef.current
      .filter((w) => ids.has(w.id))
      .reduce<WinState | null>((best, w) => (!best || w.z > best.z ? w : best), null)
    zRef.current += 1
    const z = zRef.current
    setWins((prev) =>
      prev.map((w) => (ids.has(w.id) ? { ...w, min: false, z: w.id === top?.id ? z : w.z } : w)),
    )
    if (top) setFocusId(top.id)
  }, [cancelAnim])

  const toggleMax = useCallback((id: string) => {
    zRef.current += 1
    const z = zRef.current
    setWins((prev) =>
      prev.map((w) => (w.id === id ? { ...w, max: !w.max, z, min: false } : w)),
    )
    setFocusId(id)
  }, [])

  const moveWin = useCallback(
    (id: string, x: number, y: number) => {
      const cur = winsRef.current.find((w) => w.id === id)
      if (!cur) return
      // 不让窗口被拖到完全够不着的地方：横向至少留 120px、纵向标题栏不越过菜单栏
      const maxX = window.innerWidth - 120
      const maxY = window.innerHeight - 60
      const nx = Math.min(Math.max(x, 120 - cur.w), maxX)
      const ny = Math.min(Math.max(y, MIN_Y), maxY)
      saveGeo(id, { x: nx, y: ny, w: cur.w, h: cur.h })
      setWins((prev) => prev.map((w) => (w.id === id ? { ...w, x: nx, y: ny } : w)))
    },
    [saveGeo],
  )

  /**
   * 改窗口大小。
   *
   * 只负责落值，不负责钳制——钳制必须在拖拽方向上做（往左拖时宽度变小、x 要跟着右移，
   * 到下限之后 x 就不能再动），那需要知道是哪个把手在拖，这里看不到。
   * 所以几何钳制在 `WindowFrame` 里算完再传进来。
   */
  const resizeWin = useCallback(
    (id: string, geo: { x: number; y: number; w: number; h: number }) => {
      saveGeo(id, geo)
      setWins((prev) => prev.map((w) => (w.id === id ? { ...w, ...geo, max: false } : w)))
    },
    [saveGeo],
  )

  /** 把当前可见顺序合并回完整选择，保留暂时未授权的隐藏项。 */
  const commitPinned = useCallback((visible: string[]) => {
    const previous = pinPrefRef.current
    const hidden = previous.ids.filter((id) => !APP_MAP[id] && !visible.includes(id))
    const next = { ids: [...visible, ...hidden], catalog: previous.catalog }
    pinPrefRef.current = next
    setPinPref(next)
    writePinPreference(localStorage, storageKey(), next)
    pinnedRef.current = visible
    setPinned(visible)
  }, [])

  /** 拖拽重排固定栏。存当前账号的偏好，和 `togglePin` 走同一份数据。 */
  const movePin = useCallback((id: string, to: number) => {
    const cur = pinnedRef.current
    const from = cur.indexOf(id)
    if (from < 0) return
    const target = Math.max(0, Math.min(to, cur.length - 1))
    if (from === target) return
    const next = cur.slice()
    next.splice(from, 1)
    next.splice(target, 0, id)
    commitPinned(next)
  }, [commitPinned])

  const togglePin = useCallback((id: string) => {
    const wasPinned = pinnedRef.current.includes(id)
    const next = wasPinned
      ? pinnedRef.current.filter((x) => x !== id)
      : [...pinnedRef.current, id]
    commitPinned(next)
    setTemp((prev) => {
      // 变固定：从临时栏搬到固定栏
      if (!wasPinned) return prev.filter((i) => i.id !== id)
      // 取消固定：还开着的回到临时栏末尾；没开着的就直接离开 Dock
      if (prev.some((i) => i.id === id)) return prev
      const running = winsRef.current.some((w) => w.id === id)
      return running ? [...prev, { id, closedAt: null }] : prev
    })
  }, [commitPinned])

  // 视口变小后把越界的窗口拉回来，否则最大化过的窗口缩屏后会「消失」
  useEffect(() => {
    const onResize = () => {
      setWins((prev) =>
        prev.map((w) => ({
          ...w,
          x: Math.max(120 - w.w, Math.min(w.x, window.innerWidth - 120)),
          y: Math.max(26, Math.min(w.y, window.innerHeight - 60)),
        })),
      )
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 全部是稳定引用：状态变化不会让这份对象换新，动作消费者因此不会被带着重渲染
  const actions = useMemo<ShellActions>(
    () => ({
      setWinTitle,
      setWinPath,
      openApp,
      navigateWin,
      closeWin,
      ejectWin,
      minimizeWin,
      showWin,
      toggleDesktop,
      toggleMax,
      focusWin,
      moveWin,
      resizeWin,
      togglePin,
      movePin,
      setEditing,
      setLaunchpad,
    }),
    [
      setWinTitle,
      setWinPath,
      openApp,
      navigateWin,
      closeWin,
      ejectWin,
      minimizeWin,
      showWin,
      toggleDesktop,
      toggleMax,
      focusWin,
      moveWin,
      resizeWin,
      togglePin,
      movePin,
      setEditing,
      setLaunchpad,
    ],
  )

  const value = useMemo<ShellApi>(
    () => ({
      ...actions,
      wins,
      focusId,
      titles,
      paths,
      routes,
      pinned,
      temp,
      editing,
      launchpad,
    }),
    [actions, wins, focusId, titles, paths, routes, pinned, temp, editing, launchpad],
  )

  /** 面板开关与固定栏单独一层：只有用户显式操作才会换引用 */
  const ui = useMemo<ShellUi>(
    () => ({
      pinned,
      togglePin: actions.togglePin,
      movePin: actions.movePin,
      editing,
      setEditing,
      launchpad,
      setLaunchpad,
    }),
    [actions, pinned, editing, launchpad],
  )

  return (
    <ShellActionsContext.Provider value={actions}>
      <ShellRoutesContext.Provider value={routes}>
        <ShellUiContext.Provider value={ui}>
          <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
        </ShellUiContext.Provider>
      </ShellRoutesContext.Provider>
    </ShellActionsContext.Provider>
  )
}

/** 只取稳定动作：窗口与桌面组件用它，避免被窗口几何的高频更新带着重渲染 */
export function useShellActions(): ShellActions {
  const ctx = useContext(ShellActionsContext)
  if (!ctx) throw new Error('useShellActions 必须在 ShellProvider 内使用')
  return ctx
}

/**
 * 只取「面板开关 + 固定栏」：给设置面板这类只在用户显式操作时才需要变的组件用。
 * 窗口开关、聚焦、拖拽都不会让它重渲染。
 */
export function useShellUi(): ShellUi {
  const ctx = useContext(ShellUiContext)
  if (!ctx) throw new Error('useShellUi 必须在 ShellProvider 内使用')
  return ctx
}

export function useShell(): ShellApi {
  const ctx = useContext(ShellContext)
  if (!ctx) throw new Error('useShell 必须在 ShellProvider 内使用')
  return ctx
}

/**
 * 只取初始路由表。给联邦入口用：读得到 routes，但不会被 wins / titles 的高频
 * 更新带着重渲染（远程应用的整棵树重渲染代价远高于外壳组件）。
 */
export function useShellRoutes(): Record<string, string> {
  const ctx = useContext(ShellRoutesContext)
  if (!ctx) throw new Error('useShellRoutes 必须在 ShellProvider 内使用')
  return ctx
}
