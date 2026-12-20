/**
 * 桌面组件布局：尺寸族、自由坐标、持久化与旧数据迁移。
 *
 * 桌面是 macOS 式的**自由摆放**：每个组件带 `x/y` 坐标（单位 = 网格 pitch），
 * 整数表示对齐网格，小数表示自由落点。拖动只在编辑态开启，吸附/边缘吸附由
 * `Desktop` 在指针层算好后把最终坐标传进来；这里只负责钳制到容器内、持久化，
 * 不再拆散/重排别的组件（自由落点允许重叠）。`packItems` 仅用于默认布局和
 * 「添加」按钮的自动落位，`nearestFree` 只服务于改尺寸时的避让。
 *
 * 旧数据（v1 纯数组 / v2 `{ free, items }`）自动迁移成 v3：顺序保留，已有的
 * `x/y` 保留，缺失的按顺序补坐标，用户摆好的桌面不会因为升级被清空。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readPref, removePref, subscribePrefs, writePref } from '../lib/preferences'
import {
  DESKTOP_LAYOUT_MODIFY_URN,
  DESKTOP_LAYOUT_QUERY_URN,
  desktopPermsReady,
  fetchManagedLayout,
  fetchRoleOptions,
  getRemoteCatalog,
  hasDesktopLayoutPerm,
  loadDesktopPerms,
  getRemoteLayout,
  initWidgetCatalog,
  keyParts,
  saveManagedLayout,
  subscribeWidgetCatalog,
  widgetKey,
  type CatalogLayout,
  type RenderType,
  type RoleOption,
} from '../lib/widgetCatalog'

/**
 * 组件的完整 id：内置组件是裸 code（如 `clock`），应用注册的是 `source:code`。
 * 这样不同来源的组件可以同名，也不会和内置组件撞车。
 */
export type WidgetId = string

export type WidgetSize = 'small' | 'medium' | 'large' | 'xl'

export const SIZE_FAMILY: Record<WidgetSize, { w: number; h: number; label: string }> = {
  small: { w: 1, h: 1, label: '小' },
  medium: { w: 2, h: 1, label: '中' },
  large: { w: 2, h: 2, label: '大' },
  xl: { w: 4, h: 2, label: '特大' },
}

export const SIZE_ORDER: WidgetSize[] = ['small', 'medium', 'large', 'xl']

export interface WidgetDef {
  id: WidgetId
  /** 定义来源：uiam 内置或应用编码 */
  source: string
  code: string
  name: string
  /** 小组件中心里的描述：动词开头，不说「此组件显示…」 */
  desc: string
  category: string
  size: WidgetSize
  /** 这个组件允许的尺寸；大尺寸必须带来信息增量，不是把小卡拉大 */
  sizes: WidgetSize[]
  /** 渲染方式；内置组件走专属渲染，其余按 iframe/data/placeholder 分派 */
  renderType: RenderType
  /** iframe 地址或数据端点地址 */
  renderTarget: string | null
  sortOrder: number
  enabled: boolean
}

export interface LayoutItem {
  id: WidgetId
  size: WidgetSize
  /**
   * 自由坐标，单位是一个网格 pitch（`--wg-unit + --wg-gap`）。
   * 整数 = 对齐某条网格线；小数 = 用户没触发吸附时的自由落点。
   */
  x: number
  y: number
}

/** 小组件中心拖放落点：已经是最终坐标，不再自动找空位 */
export interface AddAt {
  x: number
  y: number
}

interface LayoutState {
  version: number
  items: LayoutItem[]
}

/**
 * 桌面编辑的作用域。个人配置即时写偏好；角色/默认布局是管理员配置，
 * 编辑期间只改本地草稿、点保存才写 `uiam_widget_layout`，避免拖动一次就落库。
 */
export type LayoutScope =
  | { kind: 'user' }
  | { kind: 'role'; roleId: string; roleName: string }
  | { kind: 'default' }

/**
 * 布局版本。v4 补新组件；v5/v6/v7 调过生活卡尺寸；v8 定为时钟/日历 1×1；
 * v9 加回数字时钟；v10 按反馈把数字时钟定为一格、天气定为两格（2×1）；
 * v11 补上「当前用户」卡片；v12 补上「我的消息」「我的报警」；
 * v13 将两张消息卡合并为一个「通知」组件，并移除旧 id；
 * v14 修正 v13 SQL 把通知卡放到 y=200 导致落在可视区域外的问题；
 * v15 补上「待办」卡片：OA 待办要能从桌面直接看见，不只挂在顶栏弹层里。
 * 用版本号而不是「每次缺了就补」，是为了让用户手动移除的卡片不会被反复加回来。
 */
const VERSION = 15
/** 从旧版本升级时一次性补进桌面的新组件 */
const INTRODUCED_IN_V4: WidgetId[] = ['weather', 'calendar']
const INTRODUCED_IN_V9: WidgetId[] = ['clock-digital']
const INTRODUCED_IN_V11: WidgetId[] = ['user']
// v13 起消息/报警两卡合并为「通知」；旧 id（my-messages/my-alarms）已不在组件字典里，
// 历史存档残留由 upgradeToV13 过滤后补 notifications，不再作为待追加组件。
const INTRODUCED_IN_V13: WidgetId[] = ['notifications']
/** v15 补进桌面：桌面待办卡片 */
const INTRODUCED_IN_V15: WidgetId[] = ['todo']
/** v8 里调整尺寸的组件 */
const RESIZED_IN_V8: WidgetId[] = ['weather', 'clock', 'calendar']
/** v10 里调整尺寸的组件 */
const RESIZED_IN_V10: WidgetId[] = ['clock-digital', 'weather']

/**
 * 内置定义只作为后端不可达时的兜底。正常启动时会被数据库定义覆盖；
 * 后端定义里停掉的组件在这里也会标成 disabled，不再出现在小组件中心。
 */
const BUILTIN_DEFS: WidgetDef[] = [
  { id: 'clock', source: 'uiam', code: 'clock', name: '时钟', desc: '一格方卡里的表盘与秒针', category: '生活', size: 'small', sizes: ['small', 'medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 10, enabled: true },
  { id: 'clock-digital', source: 'uiam', code: 'clock-digital', name: '数字时钟', desc: '一格方卡里的大号数字时间', category: '生活', size: 'small', sizes: ['small', 'medium'], renderType: 'builtin', renderTarget: null, sortOrder: 11, enabled: true },
  { id: 'weather', source: 'uiam', code: 'weather', name: '天气', desc: '实时天气、逐小时与未来几天预报', category: '生活', size: 'medium', sizes: ['small', 'medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 20, enabled: true },
  { id: 'calendar', source: 'uiam', code: 'calendar', name: '日历', desc: '今天的日期与农历', category: '生活', size: 'small', sizes: ['small', 'medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 30, enabled: true },
  { id: 'count', source: 'uiam', code: 'count', name: '网关实例', desc: '查看网关实例总数', category: '概览', size: 'small', sizes: ['small', 'medium'], renderType: 'builtin', renderTarget: null, sortOrder: 40, enabled: true },
  { id: 'enabled', source: 'uiam', code: 'enabled', name: '启用中', desc: '掌握启用比例与停用数量', category: '概览', size: 'small', sizes: ['small', 'medium'], renderType: 'builtin', renderTarget: null, sortOrder: 41, enabled: true },
  { id: 'apps', source: 'uiam', code: 'apps', name: '快捷应用', desc: '一键打开常用管理应用', category: '快捷', size: 'large', sizes: ['medium', 'large'], renderType: 'builtin', renderTarget: null, sortOrder: 50, enabled: true },
  { id: 'user', source: 'uiam', code: 'user', name: '当前用户', desc: '查看登录账号与会话状态', category: '快捷', size: 'medium', sizes: ['small', 'medium', 'large'], renderType: 'builtin', renderTarget: null, sortOrder: 51, enabled: true },
  { id: 'notifications', source: 'uiam', code: 'notifications', name: '通知', desc: '在一个面板里查看消息与报警，支持筛选、搜索和全部已读', category: '消息', size: 'large', sizes: ['small', 'medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 52, enabled: true },
  { id: 'todo', source: 'uiam', code: 'todo', name: '待办', desc: '桌面上直接办待签收与已签收的任务，并看我发起走到哪一步', category: '工作', size: 'medium', sizes: ['small', 'medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 53, enabled: true },
  { id: 'nodes', source: 'uiam', code: 'nodes', name: '实例状态', desc: '扫一眼各实例的运行状态', category: '概览', size: 'large', sizes: ['medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 60, enabled: true },
  { id: 'releases', source: 'uiam', code: 'releases', name: '最近发布', desc: '查看最近的发布与推送结果', category: '发布', size: 'medium', sizes: ['medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 70, enabled: true },
  { id: 'unpushed', source: 'uiam', code: 'unpushed', name: '未推送', desc: '查看还差多少次配置推送', category: '发布', size: 'small', sizes: ['small', 'medium'], renderType: 'builtin', renderTarget: null, sortOrder: 71, enabled: true },
  { id: 'attention', source: 'uiam', code: 'attention', name: '待处理', desc: '处理从未发布或推送失败的实例', category: '发布', size: 'medium', sizes: ['medium', 'large', 'xl'], renderType: 'builtin', renderTarget: null, sortOrder: 72, enabled: true },
]

/** 保持 Record 形态，桌面里大量 `WIDGET_DEFS[id]` 的读法不用改 */
export const WIDGET_DEFS: Record<WidgetId, WidgetDef> = Object.fromEntries(
  BUILTIN_DEFS.map((def) => [def.id, { ...def }]),
)

/** 用数据库定义重建目录：内置项仍在，但服务端停掉的会标为 disabled */
function applyCatalog() {
  const fromServer = getRemoteCatalog()
  if (!fromServer) return
  const next: Record<WidgetId, WidgetDef> = {}
  for (const def of BUILTIN_DEFS) next[def.id] = { ...def, enabled: false }
  for (const row of fromServer) {
    next[row.id] = {
      id: row.id,
      source: row.source,
      code: row.code,
      name: row.name,
      desc: row.description,
      category: row.category,
      size: row.defaultSize,
      sizes: row.sizes,
      renderType: row.renderType,
      renderTarget: row.renderTarget,
      sortOrder: row.sortOrder,
      enabled: row.enabled,
    }
  }
  for (const key of Object.keys(WIDGET_DEFS)) delete WIDGET_DEFS[key]
  Object.assign(WIDGET_DEFS, next)
}

export function enabledWidgetDefs(): WidgetDef[] {
  return Object.values(WIDGET_DEFS)
    .filter((def) => def.enabled)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
}

/** 默认顺序：只描述「放什么、多大」，坐标由 `packItems` 生成 */
const DEFAULT_ORDER: Array<Pick<LayoutItem, 'id' | 'size'>> = [
  { id: 'weather', size: 'medium' },
  { id: 'clock', size: 'small' },
  { id: 'clock-digital', size: 'small' },
  { id: 'calendar', size: 'small' },
  { id: 'user', size: 'medium' },
  { id: 'todo', size: 'medium' },
  { id: 'notifications', size: 'large' },
  { id: 'count', size: 'small' },
  { id: 'enabled', size: 'small' },
  { id: 'releases', size: 'medium' },
  { id: 'unpushed', size: 'small' },
  { id: 'apps', size: 'large' },
  { id: 'nodes', size: 'large' },
  { id: 'attention', size: 'medium' },
]

/** 默认按 4 列摆；实际列数更少时由渲染层裁剪 */
const DEFAULT_COLUMNS = 4

/**
 * 读取存档时允许的最大列数。这里**不是**当前屏幕的列数——宽屏 2560px/75% 缩放
 * 已经有 13 列，写死 12 会把最右一列的 x 从 12 夹回 11：拖过去松手后
 * `writePref` 同步广播，`load()` 再读一次就把坐标改小，表现为「右边那格拖不过去」。
 * 运行时的真实列数由容器宽度算，渲染层再按当前列数 clamp；存档只拦明显的脏数据。
 */
const STORED_COLUMNS = 64

const KEY = 'uiam-desktop' as const

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function collides(a: Rect, b: Rect) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

function fits(occupied: Rect[], rect: Rect) {
  return !occupied.some((other) => collides(other, rect))
}

function clampX(x: number, w: number, columns: number) {
  return Math.max(0, Math.min(x, Math.max(0, columns - w)))
}

/** 用像素边界算出来的右边界钳制，允许小数坐标落到最后一列之外的容器留白 */
function clampTo(x: number, max: number) {
  return Math.max(0, Math.min(x, Math.max(0, max)))
}

/** 尺寸 → 当前列数下的实际格数；窄屏不会让 4 列组件溢出容器 */
export function gridOf(size: WidgetSize, columns: number): { w: number; h: number } {
  const { w, h } = SIZE_FAMILY[size]
  return { w: Math.max(1, Math.min(w, Math.max(1, columns))), h }
}

/** row-major 找第一个能放下的位置；放不下就继续往下扩行 */
function firstFree(occupied: Rect[], w: number, h: number, columns: number) {
  const cols = Math.max(1, columns)
  const width = Math.min(w, cols)
  const limit = Math.max(occupied.length, 1) * 4 + 32
  for (let y = 0; y < limit; y += 1) {
    for (let x = 0; x <= cols - width; x += 1) {
      if (fits(occupied, { x, y, w: width, h })) return { x, y }
    }
  }
  return { x: 0, y: limit }
}

/**
 * 从落点向外按曼哈顿距离找最近的空位。
 * 落点本身可用时原样返回，拖动手感不会「一跳就到角落」。
 */
export function nearestFree(
  occupied: Rect[],
  w: number,
  h: number,
  x: number,
  y: number,
  columns: number,
): { x: number; y: number } {
  const cols = Math.max(1, columns)
  const width = Math.min(w, cols)
  const targetX = clampX(x, width, cols)
  const targetY = Math.max(0, y)
  if (fits(occupied, { x: targetX, y: targetY, w: width, h })) {
    return { x: targetX, y: targetY }
  }

  const maxY = Math.max(targetY, ...occupied.map((rect) => rect.y + rect.h)) + 24
  let best: { x: number; y: number } | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (let yy = 0; yy <= maxY; yy += 1) {
    for (let xx = 0; xx <= cols - width; xx += 1) {
      if (!fits(occupied, { x: xx, y: yy, w: width, h })) continue
      const distance = Math.abs(xx - targetX) + Math.abs(yy - targetY)
      if (distance < bestDistance) {
        best = { x: xx, y: yy }
        bestDistance = distance
      }
    }
  }
  return best ?? firstFree(occupied, width, h, cols)
}

function rectOf(item: LayoutItem, columns: number): Rect & { id: WidgetId } {
  const { w, h } = gridOf(item.size, columns)
  // 不再夹到 columns-w：自由落点可以进最后一列右侧的留白
  return {
    id: item.id,
    x: clampTo(item.x, STORED_COLUMNS),
    y: Math.max(0, item.y),
    w,
    h,
  }
}

/** 让某个组件落在不与别人重叠的位置：原位可用就不动，被占才就近挪 */
function settleItem(items: LayoutItem[], id: WidgetId, columns: number): LayoutItem[] {
  const target = items.find((it) => it.id === id)
  if (!target) return items
  const occupied = occupiedOf(items, id, columns)
  const { w, h } = gridOf(target.size, columns)
  const spot = nearestFree(occupied, w, h, target.x, target.y, columns)
  if (spot.x === target.x && spot.y === target.y) return items
  return items.map((it) => (it.id === id ? { ...it, x: spot.x, y: spot.y } : it))
}

/** 已有组件的占位矩形；`exceptId` 用于移动/改尺寸时排除自己 */
function occupiedOf(items: LayoutItem[], exceptId: WidgetId | null, columns: number): Rect[] {
  return items
    .filter((it) => it.id !== exceptId)
    .map((it) => {
      const { w, h } = gridOf(it.size, columns)
      return {
        x: clampTo(it.x, STORED_COLUMNS),
        y: Math.max(0, it.y),
        w,
        h,
      }
    })
}

/** 按数组顺序做 first-fit 排布；用于默认布局与新增组件 */
export function packItems(
  order: Array<Pick<LayoutItem, 'id' | 'size'>>,
  columns = DEFAULT_COLUMNS,
): LayoutItem[] {
  const occupied: Rect[] = []
  const placed: LayoutItem[] = []
  for (const item of order) {
    const { w, h } = gridOf(item.size, columns)
    const spot = firstFree(occupied, w, h, columns)
    placed.push({ id: item.id, size: item.size, x: spot.x, y: spot.y })
    occupied.push({ ...spot, w, h })
  }
  return placed
}

const DEFAULT_STATE: LayoutState = {
  version: VERSION,
  items: packItems(DEFAULT_ORDER, DEFAULT_COLUMNS),
}

/** 旧的 w/h 格数 → 新尺寸族。3×1、4×1 这类不存在的组合归到最接近的一档 */
function legacySize(w: number, h: number): WidgetSize {
  if (h >= 2 && w >= 4) return 'xl'
  if (h >= 2 || (w === 2 && h === 2)) return 'large'
  if (w >= 2) return 'medium'
  return 'small'
}

interface RawItem {
  id?: unknown
  /** 新格式：来源 + 编码，与数据库/服务端布局一致 */
  source?: unknown
  code?: unknown
  size?: unknown
  x?: unknown
  y?: unknown
  w?: unknown
  h?: unknown
}

/**
 * 把任意来源的条目整理成合法布局：
 * 去重、修正尺寸、缺失/冲突的坐标按顺序补空位。
 */
function sanitizeItems(raw: unknown, keepCoords: boolean): LayoutItem[] | null {
  if (!Array.isArray(raw)) return null
  const seen = new Set<string>()
  const picked: LayoutItem[] = []
  for (const entry of raw as RawItem[]) {
    // 新存档用 source+code，老存档用裸 id；两者最终都归一成内部 id
    const rawId = typeof entry?.id === 'string' && entry.id
      ? entry.id
      : typeof entry?.source === 'string' && typeof entry?.code === 'string'
        ? widgetKey(entry.source, entry.code)
        : null
    const id = rawId
    if (!id || typeof id !== 'string' || seen.has(id)) continue
    seen.add(id)
    const def = WIDGET_DEFS[id]
    // 应用注册的组件可能还没拉到目录（或目录暂时不可达），按存档尺寸保留，
    // 否则用户摆好的卡片会在刷新瞬间凭空消失。
    const size =
      def && def.sizes.includes(entry.size as WidgetSize)
        ? (entry.size as WidgetSize)
        : SIZE_ORDER.includes(entry.size as WidgetSize)
          ? (entry.size as WidgetSize)
          : (def?.size ?? 'small')
    // v14：v13 自动追加的通知卡位于 y>=100；即使原始版本号丢失，也按已知坏坐标回收。
    const isFarAwayNotification = id === 'notifications' && Number(entry.y) >= 100
    const hasCoords =
      keepCoords && Number.isFinite(entry.x) && Number.isFinite(entry.y) && !isFarAwayNotification
    picked.push({
      id,
      size,
      x: hasCoords ? clampTo(entry.x as number, STORED_COLUMNS) : -1,
      y: hasCoords ? Math.max(0, entry.y as number) : -1,
    })
  }
  if (picked.length === 0) return null

  const occupied: Rect[] = []
  const items: LayoutItem[] = []
  for (const item of picked) {
    const { w, h } = gridOf(item.size, STORED_COLUMNS)
    const hasSpot =
      item.x >= 0 &&
      item.y >= 0 &&
      fits(occupied, { x: clampTo(item.x, STORED_COLUMNS), y: item.y, w, h })
    const spot = hasSpot
      ? { x: clampTo(item.x, STORED_COLUMNS), y: item.y }
      : firstFree(occupied, w, h, DEFAULT_COLUMNS)
    items.push({ ...item, ...spot })
    occupied.push({ ...spot, w, h })
  }
  return items
}

/** 老布局升级时追加新卡片：已有卡片的位置一个都不动，新卡片找第一个空位 */
function appendNewItems(items: LayoutItem[], ids: WidgetId[]): LayoutItem[] {
  let next = items
  for (const id of ids) {
    if (next.some((it) => it.id === id)) continue
    const def = WIDGET_DEFS[id]
    // 目录里已不存在的组件（如被合并下线的旧消息卡）直接跳过：
    // 不读 def.size、不追加，避免对 undefined 取属性导致整桌崩溃。
    if (!def) continue
    const { w, h } = gridOf(def.size, DEFAULT_COLUMNS)
    const spot = firstFree(occupiedOf(next, null, DEFAULT_COLUMNS), w, h, DEFAULT_COLUMNS)
    next = [...next, { id, size: def.size, ...spot }]
  }
  return next
}

/** v13：旧的消息/报警两卡合一，先移除旧 id 再补新通知卡。 */
function upgradeToV13(items: LayoutItem[]): LayoutItem[] {
  return appendNewItems(
    items.filter((item) => item.id !== 'my-messages' && item.id !== 'my-alarms'),
    INTRODUCED_IN_V13,
  )
}

/**
 * v14：旧迁移给通知卡统一写了 y=200，虽然合法但在可视桌面之外。
 * 只回收这个已知的自动追加坐标（>=100），其它自由摆放一律保留。
 */
function repairV14NotificationPosition(items: LayoutItem[]): LayoutItem[] {
  // sanitizeItems 已在保留坐标前回收已知的超远通知卡，这里只负责提升版本。
  return items
}

function upgradeToV14(items: LayoutItem[]): LayoutItem[] {
  return repairV14NotificationPosition(items)
}

/** 老布局升级到 v8：时钟/日历缩成小方块、天气放大，就近避开原有卡片 */
function upgradeToV8(items: LayoutItem[]): LayoutItem[] {
  let next = items
  for (const id of RESIZED_IN_V8) {
    if (!next.some((it) => it.id === id)) continue
    next = next.map((it) =>
      it.id === id ? { ...it, size: WIDGET_DEFS[id]?.size ?? it.size } : it,
    )
    next = settleItem(next, id, DEFAULT_COLUMNS)
  }
  return next
}

/** 老布局升级到 v10：数字时钟缩成一格、天气改成两格，就近避开原有卡片 */
function upgradeToV10(items: LayoutItem[]): LayoutItem[] {
  let next = items
  for (const id of RESIZED_IN_V10) {
    if (!next.some((it) => it.id === id)) continue
    next = next.map((it) => (it.id === id ? { ...it, size: WIDGET_DEFS[id]?.size ?? it.size } : it))
    next = settleItem(next, id, DEFAULT_COLUMNS)
  }
  return next
}

/** 存档声明的版本号；纯数组（v1）与坏数据都按 1 处理 */
function storedVersion(raw: unknown): number {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return Number((raw as { version?: unknown }).version) || 1
  }
  return 1
}

/**
 * 存档归一入口：先按老版本迁移到 v14 形态，再按存档版本判断是否补 v15 的待办卡。
 * 判断用「存档里的版本」而不是迁移结果的版本，这样用户主动删掉待办卡后不会被加回来。
 */
export function normalizeState(raw: unknown): LayoutState {
  const state = migrateState(raw)
  if (storedVersion(raw) >= 15) return state
  return { version: VERSION, items: appendNewItems(state.items, INTRODUCED_IN_V15) }
}

function migrateState(raw: unknown): LayoutState {
  // v2/v3/v4：{ version, free?, items }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const state = raw as { version?: unknown; free?: unknown; items?: unknown }
    const rawVersion = Number(state.version) || 1
    // v2 的 free:false 代表「紧凑顺序」，升级后按数组顺序重新排；free:true 保留坐标
    const keepCoords = state.free !== false
    const items = sanitizeItems(state.items, keepCoords)
    if (items) {
      if (rawVersion === VERSION) return { version: VERSION, items }
      if (rawVersion === 13) return { version: VERSION, items: upgradeToV14(items) }
      if (rawVersion === 12) return { version: VERSION, items: upgradeToV13(items) }
      // v7 的布局已被 v8 彻底重排，直接落回新默认
      if (rawVersion === 7) return DEFAULT_STATE
      if (rawVersion === 8) {
        return {
          version: VERSION,
          items: upgradeToV13(upgradeToV10(
            appendNewItems(items, [...INTRODUCED_IN_V9, ...INTRODUCED_IN_V11]),
          )),
        }
      }
      // v9 桌面已经有数字时钟，只改尺寸，不挪位置
      if (rawVersion === 9) {
        return {
          version: VERSION,
          items: upgradeToV13(upgradeToV10(
            appendNewItems(items, [...INTRODUCED_IN_V11]),
          )),
        }
      }
      // v10 只补当前用户卡片，其它卡片的位置一个都不动
      if (rawVersion === 10) {
        return {
          version: VERSION,
          items: upgradeToV13(appendNewItems(items, [...INTRODUCED_IN_V11])),
        }
      }
      if (rawVersion === 11) {
        return { version: VERSION, items: upgradeToV13(items) }
      }
      return {
        version: VERSION,
        items: upgradeToV13(upgradeToV10(
          upgradeToV8(
            appendNewItems(items, [
              ...INTRODUCED_IN_V4,
              ...INTRODUCED_IN_V9,
              ...INTRODUCED_IN_V11,
            ]),
          ),
        )),
      }
    }
  }
  // v1：纯数组 [{ id, w, h }]
  if (Array.isArray(raw)) {
    const items = sanitizeItems(
      (raw as RawItem[]).map((entry) => ({
        id: entry?.id,
        size: legacySize(Number(entry?.w) || 1, Number(entry?.h) || 1),
      })),
      false,
    )
    if (items) {
      return {
        version: VERSION,
        items: upgradeToV13(upgradeToV10(
          upgradeToV8(
            appendNewItems(items, [
              ...INTRODUCED_IN_V4,
              ...INTRODUCED_IN_V9,
              ...INTRODUCED_IN_V11,
            ]),
          ),
        )),
      }
    }
  }
  return DEFAULT_STATE
}

/** 服务端布局 → 本地布局；空布局表示迁移没跑，回落到内置默认 */
function layoutFromCatalog(remote: CatalogLayout): LayoutState {
  if (!remote.items.length) return DEFAULT_STATE
  const items = sanitizeItems(
    remote.items.map((it) => ({
      id: widgetKey(it.source, it.code),
      size: it.size,
      x: it.x,
      y: it.y,
    })),
    true,
  )
  if (!items) return DEFAULT_STATE
  // 服务端个人/角色布局也可能是旧版本；不能因为数据来自远端就跳过一次性补卡。
  return normalizeState({ ...remote, version: remote.version, items: serializeItems(items) })
}

function serializeItems(items: LayoutItem[]) {
  return items.map((item) => {
    const def = WIDGET_DEFS[item.id]
    const parts = def ? { source: def.source, code: def.code } : keyParts(item.id)
    return { ...parts, size: item.size, x: item.x, y: item.y }
  })
}

/** 没有个人配置时才使用服务端布局 */
function remoteState(): LayoutState {
  const remote = getRemoteLayout()
  return remote ? layoutFromCatalog(remote) : DEFAULT_STATE
}

/**
 * 读管理员维护的指定 roleId 布局（roleId=0 为默认）。
 * 没配过时：角色布局以服务端默认布局为模板，默认布局用内置默认，
 * 让管理员「基于现状改」而不是面对空桌面。
 */
async function loadManaged(roleId: string): Promise<LayoutState> {
  applyCatalog()
  const own = await fetchManagedLayout(roleId)
  if (own) return layoutFromCatalog(own)
  if (roleId !== '0') {
    const def = await fetchManagedLayout('0')
    if (def) return layoutFromCatalog(def)
  }
  return DEFAULT_STATE
}

function hasUserLayout(): boolean {
  const raw = readPref<unknown>(KEY, null)
  return raw !== null && raw !== undefined
}

/**
 * 个人配置按数据库的来源口径落盘：`{source, code, size, x, y}`。
 * 老版本的 `{id}` 仍可读，但新写入不再把 `adm:foo` 这种组合 id 硬塞进 code。
 */
function serializeState(state: LayoutState) {
  return {
    version: VERSION,
    items: state.items.map((item) => {
      const def = WIDGET_DEFS[item.id]
      const parts = def ? { source: def.source, code: def.code } : keyParts(item.id)
      return { ...parts, size: item.size, x: item.x, y: item.y }
    }),
  }
}

function load(): LayoutState {
  applyCatalog()
  try {
    const raw = readPref<unknown>(KEY, null)
    return raw !== null && raw !== undefined ? normalizeState(raw) : remoteState()
  } catch {
    return DEFAULT_STATE
  }
}

export function useWidgetLayout() {
  const [state, setState] = useState<LayoutState>(load)
  const [scope, setScope] = useState<LayoutScope>({ kind: 'user' })
  const [roles, setRoles] = useState<RoleOption[]>([])
  const [rolesLoading, setRolesLoading] = useState(false)
  const [rolesError, setRolesError] = useState<string | null>(null)
  const [permsVersion, setPermsVersion] = useState(0)
  const couldViewRef = useRef(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const scopeRequestSeq = useRef(0)

  useEffect(
    () =>
      subscribeWidgetCatalog(() => {
        // 权限加载结束也会广播；用版本号触发 has* 重新读取模块快照。
        if (desktopPermsReady()) setPermsVersion((v) => v + 1)
      }),
    [],
  )
  useEffect(() => {
    void loadDesktopPerms(true)
  }, [])

  const canViewManagedLayout = useMemo(
    () => desktopPermsReady() && hasDesktopLayoutPerm(DESKTOP_LAYOUT_QUERY_URN),
    // permsVersion 在权限模块广播时递增，是这里读取模块快照的渲染依赖。
    [permsVersion],
  )
  const canModifyManagedLayout = useMemo(
    () => canViewManagedLayout && hasDesktopLayoutPerm(DESKTOP_LAYOUT_MODIFY_URN),
    [canViewManagedLayout, permsVersion],
  )

  const refreshRoles = useCallback(async () => {
    if (!hasDesktopLayoutPerm(DESKTOP_LAYOUT_QUERY_URN)) return
    setRolesLoading(true)
    setRolesError(null)
    try {
      setRoles(await fetchRoleOptions())
    } catch (error) {
      setRolesError(error instanceof Error ? error.message : '读取角色列表失败')
    } finally {
      setRolesLoading(false)
    }
  }, [])

  useEffect(() => {
    // initWidgetCatalog 保存后也会广播；只在权限从“不可看”变为“可看”时首载角色，
    // 避免每次目录刷新都重复请求。失败后的重试由编辑栏按钮显式触发。
    if (canViewManagedLayout && !couldViewRef.current) void refreshRoles()
    couldViewRef.current = canViewManagedLayout
  }, [canViewManagedLayout, refreshRoles])

  // 目录/布局是异步到的：到了以后重建 defs；只有个人作用域、且用户没摆过才套用服务端布局。
  // 角色/默认作用域正在编辑草稿，目录刷新不能把草稿冲掉。
  useEffect(
    () =>
      subscribeWidgetCatalog(() => {
        applyCatalog()
        if (scopeRef.current.kind !== 'user' || hasUserLayout()) return
        setState((prev) => {
          const next = remoteState()
          return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
        })
      }),
    [],
  )

  const update = useCallback(
    (next: LayoutState | ((prev: LayoutState) => LayoutState)) => {
      setState((prev) => {
        if (
          scopeRef.current.kind !== 'user' &&
          !hasDesktopLayoutPerm(DESKTOP_LAYOUT_MODIFY_URN)
        ) {
          return prev
        }
        const value = typeof next === 'function' ? next(prev) : next
        if (scopeRef.current.kind === 'user') {
          // 个人桌面保持原语义：一动就写偏好，个人配置始终优先。
          writePref(KEY, serializeState(value))
        } else {
          // 角色/默认布局是管理员草稿，只改内存，点保存才落库。
          setDirty(true)
        }
        return value
      })
    },
    [],
  )

  /** 切换编辑作用域。个人回到自己的生效布局；角色/默认读服务端原始布局当草稿。 */
  const selectScope = useCallback(async (next: LayoutScope) => {
    if (next.kind === scopeRef.current.kind &&
        (next.kind !== 'role' || scopeRef.current.kind !== 'role' ||
         next.roleId === scopeRef.current.roleId)) return
    const requestId = ++scopeRequestSeq.current
    if (next.kind === 'user') {
      setScope(next)
      setDirty(false)
      setState(load())
      return
    }
    if (!hasDesktopLayoutPerm(DESKTOP_LAYOUT_QUERY_URN)) {
      throw new Error('没有查看默认/角色桌面布局的权限')
    }
    const roleId = next.kind === 'role' ? next.roleId : '0'
    try {
      const draft = await loadManaged(roleId)
      if (requestId !== scopeRequestSeq.current) return
      setScope(next)
      setDirty(false)
      setState(draft)
    } catch (error) {
      if (requestId !== scopeRequestSeq.current) return
      // 读取失败不能先把作用域切走，否则界面显示“正在编辑新角色”，实际还是旧草稿。
      throw error
    }
  }, [])

  /** 保存当前角色/默认布局草稿；个人作用域由 `update` 即时落盘，无需保存。 */
  const saveScope = useCallback(async () => {
    const current = scopeRef.current
    if (current.kind === 'user') return
    if (!hasDesktopLayoutPerm(DESKTOP_LAYOUT_MODIFY_URN)) {
      throw new Error('没有修改默认/角色桌面布局的权限')
    }
    setSaving(true)
    try {
      const roleId = current.kind === 'role' ? current.roleId : '0'
      await saveManagedLayout({
        roleId,
        roleName: current.kind === 'role' ? current.roleName : null,
        name: current.kind === 'default' ? '默认桌面' : `${current.roleName}的桌面`,
        items: serializeState(state).items,
        version: 1,
        enabled: true,
        remark: '桌面编辑保存',
      })
      setDirty(false)
      // 刷新生效布局缓存：退出编辑态、或别的标签页没有个人配置时会用到新布局。
      // 当前作用域不是 user，目录刷新的订阅不会冲掉这份草稿。
      void initWidgetCatalog()
    } finally {
      setSaving(false)
    }
  }, [state])

  /** 「添加」按钮：没有落点，按默认顺序找第一个空位 */
  const add = useCallback(
    (id: WidgetId, size?: WidgetSize) => {
      update((prev) => {
        if (prev.items.some((it) => it.id === id)) return prev
        const def = WIDGET_DEFS[id]
        const chosen = size && def.sizes.includes(size) ? size : def.size
        const { w, h } = gridOf(chosen, DEFAULT_COLUMNS)
        const occupied = occupiedOf(prev.items, null, DEFAULT_COLUMNS)
        const spot = firstFree(occupied, w, h, DEFAULT_COLUMNS)
        return {
          version: VERSION,
          items: [...prev.items, { id, size: chosen, x: spot.x, y: spot.y }],
        }
      })
    },
    [update],
  )

  /**
   * 小组件中心拖放：坐标由 Desktop 算好（含吸附），原样落位，允许压住别的组件。
   * `maxX` 是按容器像素宽度算出的右边界，让组件能进最后一列右边的留白。
   */
  const addAt = useCallback(
    (id: WidgetId, size: WidgetSize, at: AddAt, maxX: number) => {
      update((prev) => {
        if (prev.items.some((it) => it.id === id)) return prev
        return {
          version: VERSION,
          items: [
            ...prev.items,
            { id, size, x: clampTo(at.x, maxX), y: Math.max(0, at.y) },
          ],
        }
      })
    },
    [update],
  )

  const remove = useCallback((id: WidgetId) => {
    update((prev) => ({ ...prev, items: prev.items.filter((it) => it.id !== id) }))
  }, [update])

  /**
   * 改尺寸时卡片尽量钉在原位，放不下的部分把周围卡片推开——手柄不从鼠标下跑掉。
   * 自由落点的小数坐标要保留，所以右边界用像素算出来的 `maxX`，不是列数。
   */
  const resizeAt = useCallback(
    (
      items: LayoutItem[],
      id: WidgetId,
      size: WidgetSize,
      columns: number,
      maxX = STORED_COLUMNS,
    ): LayoutItem[] => {
      const target = items.find((it) => it.id === id)
      if (!target) return items
      const { w, h } = gridOf(size, columns)
      const x = clampTo(target.x, maxX)
      const y = Math.max(0, target.y)
      const rect = { x, y, w, h }
      let next = items.map((it) => (it.id === id ? { ...it, size, x, y } : it))
      const hits = items
        .filter((it) => it.id !== id)
        .map((it) => rectOf(it, columns))
        .filter((other) => collides(other, rect))
        .sort(
          (a, b) =>
            Math.abs(a.x - x) + Math.abs(a.y - y) - (Math.abs(b.x - x) + Math.abs(b.y - y)),
        )
      for (const hit of hits) {
        const current = next.find((it) => it.id === hit.id)
        if (!current) continue
        if (!collides(rectOf(current, columns), rect)) continue
        next = settleItem(next, hit.id, columns)
      }
      return next
    },
    [],
  )

  const setSize = useCallback(
    (id: WidgetId, size: WidgetSize, columns = DEFAULT_COLUMNS, maxX = STORED_COLUMNS) => {
      update((prev) => {
        if (!WIDGET_DEFS[id].sizes.includes(size)) return prev
        return { version: VERSION, items: resizeAt(prev.items, id, size, columns, maxX) }
      })
    },
    [update, resizeAt],
  )

  /** 尺寸手柄：在该组件允许的尺寸里循环 */
  const cycleSize = useCallback(
    (id: WidgetId, columns = DEFAULT_COLUMNS, maxX = STORED_COLUMNS) => {
      update((prev) => {
        const item = prev.items.find((it) => it.id === id)
        if (!item) return prev
        const sizes = WIDGET_DEFS[id].sizes
        const next = sizes[(sizes.indexOf(item.size) + 1) % sizes.length]
        return { version: VERSION, items: resizeAt(prev.items, id, next, columns, maxX) }
      })
    },
    [update, resizeAt],
  )

  /**
   * 自由摆放：吸附与边缘吸附都在 Desktop 指针层算完，这里只做边界钳制并落盘。
   * 不推动、不重排其他组件——用户选的就是「松手在哪就在哪，允许重叠」。
   */
  const move = useCallback(
    (id: WidgetId, x: number, y: number, maxX: number) => {
      update((prev) => ({
        version: VERSION,
        items: prev.items.map((it) =>
          it.id === id ? { ...it, x: clampTo(x, maxX), y: Math.max(0, y) } : it,
        ),
      }))
    },
    [update],
  )

  /**
   * 放弃改动。个人作用域 = 删掉自己的桌面偏好，回到服务端下发的角色/默认布局；
   * 角色/默认作用域 = 重新读服务端原始布局，丢掉未保存的草稿，不碰个人偏好。
   */
  const reset = useCallback(() => {
    const current = scopeRef.current
    if (current.kind === 'user') {
      removePref(KEY)
      setState(remoteState())
      return
    }
    const roleId = current.kind === 'role' ? current.roleId : '0'
    return loadManaged(roleId).then((draft) => {
      setState(draft)
      setDirty(false)
    })
  }, [])

  // 远端偏好 hydrate / 其它标签页改动后重读一次本地快照；
  // 值没变就返回原对象，不会因为 writePref 自己触发的通知形成循环
  useEffect(
    () =>
      subscribePrefs(() => {
        // 角色/默认作用域编辑的是布局表，与个人偏好无关，别被偏好变更冲掉草稿。
        if (scopeRef.current.kind !== 'user') return
        const next = load()
        setState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      }),
    [],
  )

  const rest = useMemo(
    () =>
      enabledWidgetDefs()
        .map((def) => def.id)
        .filter((id) => !state.items.some((it) => it.id === id)),
    [state.items],
  )

  const layoutSource = hasUserLayout() ? 'user' : (getRemoteLayout()?.source ?? 'default')

  return {
    layout: state.items,
    layoutSource,
    scope,
    roles,
    rolesLoading,
    rolesError,
    canViewManagedLayout,
    canModifyManagedLayout,
    dirty,
    saving,
    selectScope,
    saveScope,
    refreshRoles,
    add, addAt, remove, setSize, cycleSize, move, reset, rest,
  }
}
