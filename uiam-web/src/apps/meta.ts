/**
 * 应用注册表。
 *
 * ## 谁定义应用
 *
 * **adm 定义，uiam 渲染。**
 *
 * - `adm_app` 是唯一来源：叫什么、属于哪一端、点开去哪个地址、图标、排序、启停。
 *   运行期由 `directory.ts` 从 `GET /adm/app/directory` 拉下来，`applyDirectory`
 *   在这里合并。
 * - uiam 保留**渲染器**：`code` → 怎么活（内置 React 组件 / 联邦远程模块 /
 *   站内 iframe / 新标签页）。内置面板靠 code 匹配编译期组件；新增联邦应用则读 adm
 *   下发的 `remoteName` / `remoteModule` / `remoteEntry`，运行时注册，不用改前端发布。
 * - `BUILTIN_APPS` 只在开发免登录模式（没目录可拉）下兜底；生产已登录时目录
 *   为空就是「这个账号没有被授权任何应用」，不能拿内置清单把授权抹平。
 *   它同时充当**外观参考表**——渐变配色、默认窗口尺寸、初始路由这些属于端上的
 *   呈现，不进数据库。
 *
 * 外壳（Dock / 启动台 / 窗口）只依赖 `APPS` / `APP_MAP` 这两个同步表，不 import
 * 任何业务组件；`APP_MAP` 是原地重建的，订阅 `useRegistryVersion()` 拿新引用。
 *
 * ## 一条硬规则
 *
 * `id` 就是 adm 的 `code`，窗口、偏好、打开次数、Dock 固定项全按它索引。
 * 内置面板（gateway / api / settings / life / about）的 `code` 改了，前端就
 * 找不到组件，那个应用在桌面上变成「没接入」——这是改 code 的唯一代价。
 */
import { useSyncExternalStore } from 'react'
import { hasPermUrn, subscribeWidgetCatalog } from '../lib/widgetCatalog'
import { platformEntryVisible } from './platform/model'
import { APP_TONE, glyphOf, toneOf, type TileTone } from './AppIcon'
import type { AppCaps, AppMode } from './runtime'

/** 后台下发的模块联邦坐标；完整 id 为 `${name}/${module}` */
export interface FederatedRemote {
  name: string
  module: string
  entry: string
}

export interface AppMeta {
  /** 应用编码 = adm `adm_app.code`；内置应用沿用原来的 id */
  id: string
  name: string
  desc: string
  /** 图标磁贴的三段色（top / mid / bottom）：内置应用取 APP_TONE，目录新应用与自定义现算 */
  tone: TileTone
  /** 默认窗口尺寸，实际开窗时会按视口裁一下 */
  w: number
  h: number
  /** 渲染方式；不填按 internal 处理 */
  mode?: AppMode
  /** iframe / external / 联邦失败时的独立出口地址 */
  url?: string
  /** iframe 打开后希望子应用定位到的初始路由 */
  route?: string
  /** 显式覆盖的能力；不填由模式推断 */
  caps?: Partial<AppCaps>
  /** 图标图片地址（http(s) 或站点相对路径）；内置应用靠 `AppIcon` 的矢量图，不填 */
  icon?: string
  /** 联邦远程坐标（来自 adm 目录）：三者同时有值时按 module federation 动态加载 */
  remote?: FederatedRemote
  /**
   * 运行期给个人挂的快捷方式（偏好 `uiam-apps`），不是应用定义。
   * 只允许 `iframe` / `external` 两种模式。
   */
  custom?: boolean
  /** 端类型：1-web、2-移动端、3-平板端、4-桌面客户端；来自 adm 目录 */
  clientType?: number
  /** 名字 / 简介 / 入口 / 图标 / 排序来自 adm 目录，不是前端写死的 */
  managed?: boolean
  /** adm 下发的应用主键，仅用于当前用户凭证接口；不是内部应用的数字 ID */
  appDbId?: string
  authAdapter?: string
  personalEnabled?: boolean
  personalConfigured?: boolean
  sharedEnabled?: boolean
  sharedConfigured?: boolean
  allowSharedFallback?: boolean
}

/** `adm_app.kind`：1 独立应用、2 聚合应用、3 外部应用（平台之外的既有前端，共用 adm 单点会话，只按 homeUrl 打开） */
const APP_KIND_EXTERNAL = 3

/** 端类型文案；与 `adm-api/src/dic/client_type.rs` 一一对应 */
export const CLIENT_TYPE_LABELS: Record<number, string> = {
  1: 'Web',
  2: '移动端',
  3: '平板端',
  4: '桌面客户端',
}

export function clientTypeLabel(type: number | undefined): string {
  const value = type ?? 1
  return CLIENT_TYPE_LABELS[value] ?? `端 ${value}`
}

/** 开发联调时允许把子应用指到别处；生产走同源前缀 */
function webUrl(key: string, fallback: string): string {
  return (import.meta.env[key] as string | undefined)?.trim() || fallback
}

/**
 * 内置应用：**渲染器 + 外观参考 + 离线兜底**。
 *
 * 这里的 `mode` / `w` / `h` / `tone` / `route` 是前端的事实；`name` / `desc` /
 * `url` 在目录可用时会被 adm 下发的值覆盖（`url` 只作联邦失败的独立出口）。
 * 图标磁贴色统一来自 `AppIcon` 的 `APP_TONE`（一个应用一把色相，见该文件说明）。
 */
export const BUILTIN_APPS: AppMeta[] = [
  {
    // 登录账号的自助面板：属于外壳能力，不是 adm 目录授权项，目录为空/失败也保留
    id: 'profile',    name: '个人中心',
    desc: '账号资料、登录口令、角色权限与应用凭证',
    tone: APP_TONE['profile'],
    w: 860,
    h: 600,
    mode: 'internal',
  },
  {
    id: 'gateway',    name: '网关配置',
    desc: '网关配置的编辑、发布与回滚',
    tone: APP_TONE['gateway'],
    w: 1200,
    h: 680,
    mode: 'internal',
  },
  {
    id: 'api',    name: '接口速查',
    desc: '系统对外提供的全部接口',
    tone: APP_TONE['api'],
    // 接口速查是「统计卡 + 服务 tab + 满高数据表」的工作台布局，沿用其它管理应用的大窗几何
    w: 1680,
    h: 920,
    mode: 'internal',
  },
  {
    id: 'settings',    name: '系统设置',
    desc: '外观、桌面、账号与诊断',
    tone: APP_TONE['settings'],
    w: 980,
    h: 640,
    mode: 'internal',
  },
  {
    // 全局站点身份：入口按 `PUT:/uiam/site` 出现，见下方 PERM_SHELL_APPS。
    // 它改的是所有人和登录页看到的东西，所以不放进「系统设置」那一窗。
    id: 'platform',    name: '平台设置',
    desc: '站点名称与图标，对登录页和所有人生效',
    tone: APP_TONE['platform'],
    w: 980,
    h: 700,
    mode: 'internal',
  },
  {
    id: 'life',    name: '生活',
    desc: '天气、日历与时钟',
    tone: APP_TONE['life'],
    w: 900,
    h: 680,
    mode: 'internal',
  },
  {
    id: 'about',    name: '关于 uiam',
    desc: '版本、设计约束与生效路径',
    tone: APP_TONE['about'],
    w: 640,
    h: 500,
    mode: 'internal',
  },
  {
    id: 'msg',    name: '消息中心',
    desc: '消息模板、通道与投递记录',
    tone: APP_TONE['msg'],
    w: 1680,
    h: 920,
    mode: 'federation',
    // url 只作为联邦加载失败时的「独立打开」出口
    url: webUrl('VITE_MSG_WEB_URL', '/msg-web/'),
    route: '/',
  },
  {
    id: 'alarm',    name: '报警中心',
    desc: '报警规则、事件与处置记录',
    tone: APP_TONE['alarm'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_ALARM_WEB_URL', '/alarm-web/'),
    route: '/',
  },
  {
    id: 'dbz',    name: '数据改变捕获器',
    desc: 'Debezium 连接器与同步位点',
    tone: APP_TONE['dbz'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_DBZ_WEB_URL', '/dbz-web/'),
    route: '/control-panel',
  },
  {
    id: 'syn',    name: '同步控制台',
    desc: '同步任务、试跑与投递记录',
    tone: APP_TONE['syn'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_SYN_WEB_URL', '/syn-web/'),
    route: '/',
  },
  {
    id: 'adm',    name: '后台管理',
    desc: '账号、角色、菜单与登录审计',
    tone: APP_TONE['adm'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_ADM_WEB_URL', '/adm-rs-web/'),
    route: '/',
  },
  {
    // 老 admin-web（柳化控股）：平台之外的既有前端，没有联邦模块也没有 adm 菜单树，
    // 只能按入口地址在窗口里开 iframe。登录和 adm-web 一样走 adm 单点——它调用的
    // /adm-svr 认同一个 adm_auth_token Cookie，用户也已经同步，打开不用再登一次。
    // appSource=uiam 是告诉 admin-web「你在 uiam 外壳里」，让它隐藏自己的退出入口。
    id: 'admin-web',    name: '柳化控股',
    desc: '老系统入口：生产、设备、能源等业务模块',
    tone: APP_TONE['admin-web'],
    w: 1680,
    h: 920,
    mode: 'iframe',
    url: webUrl('VITE_ADMIN_WEB_URL', '/admin-web/?appSource=uiam'),
    route: '/',
  },
  {
    id: 'dtw',    name: '人员定位',
    desc: '定位数据接入与报警联调',
    tone: APP_TONE['dtw'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_DTW_WEB_URL', '/dtw-rs-web/'),
    route: '/regions',
  },
  {
    id: 'dcc',    name: '数据检查中心',
    desc: '检查项、树形分组、数据源与运行记录',
    tone: APP_TONE['dcc'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_DCC_WEB_URL', '/dcc-web/'),
    route: '/check-items',
  },
  {
    id: 'ieh',    name: '导入导出中心',
    desc: 'CSV/Excel/JSON 导入、导出与运行记录',
    tone: APP_TONE['ieh'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_IEH_WEB_URL', '/ieh-web/'),
    route: '/',
  },
  {
    id: 'jobx',    name: '计划任务',
    desc: '周期任务的注册、日志与重放',
    tone: APP_TONE['jobx'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_JOBX_WEB_URL', '/jobx-web/'),
    route: '/',
  },
  {
    id: 'oss',    name: '对象存储',
    desc: '存储桶、文件引用与上传下载',
    tone: APP_TONE['oss'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_OSS_WEB_URL', '/oss-web/'),
    route: '/',
  },
  {
    id: 'pong',    name: '网络拨测中心',
    desc: '目标、分组、拨测记录与通知配置',
    tone: APP_TONE['pong'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_PONG_WEB_URL', '/pong-web/'),
    route: '/',
  },
  {
    id: 'smw',    name: '状态机工作流',
    desc: '流程定义、实例任务、补偿与域授权',
    tone: APP_TONE['smw'],
    w: 1680,
    h: 920,
    mode: 'federation',
    url: webUrl('VITE_SMW_WEB_URL', '/smw-web/'),
    route: '/instances',
  },
]

const BUILTIN_MAP: Record<string, AppMeta> = Object.fromEntries(
  BUILTIN_APPS.map((app) => [app.id, app]),
)

/** 没有登记外观的应用按编码取一个业务亮主色：同一个编码每次颜色都一样，不会闪；两套主题都从它派生 */
const FALLBACK_ACCENTS: string[] = [
  '#9A8CFF',
  '#3AD39F',
  '#58B6FF',
  '#FF8A5C',
  '#B78CFA',
  '#3EE0D0',
  '#FBBF24',
  '#35CFE6',
  '#BFD65A',
  '#6E9BFF',
  '#FF7FA8',
  '#DE8CF2',
]

function hashText(text: string): number {
  let h = 0
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0
  return Math.abs(h)
}

/** 按种子取一个主色（自定义快捷方式与目录新应用共用） */
export function accentOf(seed: string): string {
  return FALLBACK_ACCENTS[hashText(seed) % FALLBACK_ACCENTS.length]
}

/** adm 目录下发的一行（`GET /adm/app/directory` 的 `extra[i]`） */
export interface DirectoryRow {
  code: string
  name: string
  clientType: number
  kind: number
  homeUrl?: string | null
  icon?: string | null
  remoteName?: string | null
  remoteModule?: string | null
  remoteEntry?: string | null
  sortOrder: number
  remark?: string | null
  /** adm 应用主键的字符串形式；旧后端可能不下发，凭证入口需降级为不可保存 */
  appId?: string
  authAdapter?: string | null
  openMode?: string | null
  personalEnabled?: boolean | null
  personalConfigured?: boolean | null
  sharedEnabled?: boolean | null
  sharedConfigured?: boolean | null
  allowSharedFallback?: boolean | null
}

/**
 * 目录行 → 桌面应用。
 *
 * 优先级：
 * 1. **外部应用**（`kind = 3`，老 admin-web 这类）：不认渲染器，只按 `homeUrl` 开——
 *    站内 `/…` 开窗口 iframe，完整 http(s) 开新标签页；两者都没有就是 pending。
 *    它的登录态来自同一个 adm 会话 Cookie，不需要前端换票。
 * 2. **渲染器**：`code` 命中编译期注册的内置应用或联邦远程 → 在窗口里跑
 *    （`internal` / `federation`）。这类应用即使填了 `homeUrl`，也只当「在新页面打开」
 *    的出口，窗口内容仍由渲染器决定。
 * 3. **入口地址**：没有渲染器但有 `homeUrl` → `/` 开头走窗口内 `iframe`，
 *    `http(s)` 开头走新标签页（`external`）。
 * 4. **pending**：两者都没有 → 启动台照样显示，点开说明缺什么。
 */
function fromRow(row: DirectoryRow): AppMeta {
  const look = BUILTIN_MAP[row.code]
  const homeUrl = row.homeUrl?.trim() || ''
  // 外部应用只认 adm 配的 home_url；站点没有可渲染的组件，不需要内置外观兜底地址
  const url = row.kind === APP_KIND_EXTERNAL ? homeUrl : homeUrl || look?.url
  const lookMode = look?.mode
  const byUrl: AppMode = url ? (url.startsWith('/') ? 'iframe' : 'external') : 'pending'
  // 后台下发的联邦三坐标（directory.ts 已保证要么全有、要么全无）。
  // 有坐标就是联邦应用，不需要 code 命中内置渲染器；这是新增联邦应用不用改前端的关键。
  const remote: FederatedRemote | undefined =
    row.remoteName && row.remoteModule && row.remoteEntry
      ? { name: row.remoteName, module: row.remoteModule, entry: row.remoteEntry }
      : undefined
  // 外部应用不认渲染器：后台把 code 起成内置面板同名，也不该在窗口里画 React
  const mode: AppMode =
    row.kind === APP_KIND_EXTERNAL
      ? byUrl
      : remote
        ? 'federation'
        : lookMode === 'federation' || lookMode === 'internal'
          ? lookMode
          : byUrl
  // 内置应用与认得出的工具应用直接用策展色；目录里其它新编码只有一个哈希主色，现算同一套明暗
  const glyph = glyphOf(row.code, row.name)
  const tone = look ? look.tone : glyph ? APP_TONE[glyph] : toneOf(accentOf(row.code))
  return {
    id: row.code,
    name: row.name || look?.name || row.code,
    // 简介以 adm 的备注为准；没填就沿用内置描述，别让磁贴下面空白
    desc: row.remark?.trim() || look?.desc || '',
    tone,
    w: look?.w ?? (remote ? 1680 : 1200),
    h: look?.h ?? (remote ? 920 : 760),
    mode,
    // 联邦窗口按远程应用的默认尺寸开；内置面板没有地址，别把 undefined 塞进 url
    url: mode === 'internal' ? undefined : url,
    route: look?.route,
    caps: look?.caps,
    icon: row.icon?.trim() || look?.icon,
    clientType: row.clientType,
    appDbId: row.appId,
    authAdapter: row.authAdapter ?? 'none',
    personalEnabled: row.personalEnabled === true,
    personalConfigured: row.personalConfigured === true,
    sharedEnabled: row.sharedEnabled === true,
    sharedConfigured: row.sharedConfigured === true,
    allowSharedFallback: row.allowSharedFallback === true,
    // Adminer 等禁止 iframe 的应用由 adm 策略强制新标签页，不创建必然白屏的窗口。
    ...(row.openMode === 'external' ? { mode: 'external' as AppMode } : {}),
    remote,
    managed: true,
  }
}

/**
 * 全量应用表（目录 + 个人快捷方式；目录为空时是内置清单）。
 *
 * 故意用可变数组 / 对象：`state.tsx`、`app-usage.ts`、窗口标题这些地方都是**同步**
 * 查表，改成每次取一份新对象会把订阅责任散到十几个调用点。目录或快捷方式变化时
 * 由 `rebuild` 原地重建，组件通过 `useRegistryVersion()` 拿到新引用后重渲染。
 */
export const APPS: AppMeta[] = []
export const APP_MAP: Record<string, AppMeta> = {}

let directoryRows: DirectoryRow[] = []
/** 目录是否真正到过：`true` 时即使 0 行也按「授权为空」处理，不再回落内置清单。 */
let directoryLoaded = false
/** 最近一次目录请求是否成功；网络/HTTP 失败不能当成“授权被收窄”。 */
let directoryAuthoritative = false
let customApps: AppMeta[] = []
let version = 0
const listeners = new Set<() => void>()

/**
 * 外壳自带、不受 adm 应用目录授权控制的内置面板：登录账号自己的个人中心。
 * 目录为空（账号没被授权任何业务应用）时也必须能改口令、看自己的资料。
 */
const SHELL_APP_IDS = ['profile'] as const

/**
 * 按权限出现的外壳面板。
 *
 * 站点身份（标题、favicon、登录页品牌）是**外壳的呈现参数**，不是 adm 里的业务
 * 应用，所以不进应用目录，直接在壳里按权限判定：有 `PUT:/uiam/site` 才出现在
 * Dock / 启动台。权限变化（登录换号、管理员补授权后刷新）时重建应用表。
 */
const PERM_SHELL_APPS: ReadonlyArray<{ id: string; urn: string }> = [
  { id: 'platform', urn: 'PUT:/uiam/site' },
]

function permShellAppAllowed(urn: string): boolean {
  // 开发免登录且没有目录时没有权限上下文：本地要看得见这扇窗，否则站点改动没法自测
  return platformEntryVisible(hasPermUrn(urn), import.meta.env.DEV && !directoryAuthoritative)
}

function rebuild(): void {
  const base: AppMeta[] = directoryLoaded
    ? directoryRows.map(fromRow)
    : BUILTIN_APPS.slice()
  // 内置清单里带着所有面板：没有权限的按权限面板先摘掉，再在下面按权限补回，
  // 免得「目录还没回来」的那几百毫秒里给普通账号闪一下管理员入口。
  for (const gate of PERM_SHELL_APPS) {
    if (permShellAppAllowed(gate.urn)) continue
    const index = base.findIndex((app) => app.id === gate.id)
    if (index >= 0) base.splice(index, 1)
  }
  const taken = new Set(base.map((app) => app.id))
  for (const gate of PERM_SHELL_APPS) {
    if (taken.has(gate.id)) continue
    if (!permShellAppAllowed(gate.urn)) continue
    const gated = BUILTIN_MAP[gate.id]
    if (!gated) continue
    base.push(gated)
    taken.add(gate.id)
  }
  // 目录里若将来也登记了同 code 的 profile 行，就用目录那行（fromRow 认 BUILTIN_MAP
  // 里的内置渲染器），不重复追加；否则始终补在末尾，保证入口永远存在。
  for (const id of SHELL_APP_IDS) {
    if (taken.has(id)) continue
    const shellApp = BUILTIN_MAP[id]
    if (!shellApp) continue
    base.push(shellApp)
    taken.add(id)
  }
  // 个人快捷方式不能占用目录里的编码：那是应用定义，不是偏好
  const extra = customApps.filter((app) => !taken.has(app.id))
  APPS.length = 0
  APPS.push(...base, ...extra)
  for (const key of Object.keys(APP_MAP)) delete APP_MAP[key]
  for (const app of APPS) APP_MAP[app.id] = app
  version += 1
  listeners.forEach((fn) => fn())
}

/** 授权目录到位：空数组是「授权为空」，不再回落内置清单 */
export function applyDirectory(rows: DirectoryRow[]): void {
  directoryRows = rows
  directoryLoaded = true
  directoryAuthoritative = true
  rebuild()
}

/**
 * 目录读取失败：撤下受管应用，但保留“最近一次成功目录”的授权事实。
 * 固定栏据此只隐藏、不删除用户选择，请求恢复后可以原样回来。
 */
export function markDirectoryUnavailable(): void {
  // 失败时不继续展示上一次授权清单；但不要清空固定栏偏好里的 id。
  directoryRows = []
  directoryLoaded = true
  directoryAuthoritative = false
  rebuild()
}

/** 当前 APP_MAP 是否来自一次成功的目录响应。 */
export function isDirectoryAuthoritative(): boolean {
  return directoryAuthoritative
}

/** 开发免登录等场景：目录没到过，继续用内置清单当兜底 */
export function clearDirectory(): void {
  directoryRows = []
  directoryLoaded = false
  directoryAuthoritative = false
  rebuild()
}

/** 登录账号切换：立刻撤下上一账号的目录，等待新会话的权威响应。 */
export function resetDirectoryForAccount(): void {
  directoryRows = []
  directoryLoaded = true
  directoryAuthoritative = false
  rebuild()
}

/** 个人快捷方式（偏好 `uiam-apps`）变化 */
export function applyCustomApps(custom: AppMeta[]): void {
  customApps = custom
  rebuild()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getVersion = () => version

/**
 * 订阅注册表版本号。
 *
 * `APPS` / `APP_MAP` 是原地重建的，引用不变；靠一个自增版本号让
 * `useSyncExternalStore` 看见变化，再让调用方重新读表。
 */
export function useRegistryVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion)
}

function permShellSignatureOf(): string {
  return PERM_SHELL_APPS.filter((gate) => permShellAppAllowed(gate.urn))
    .map((gate) => gate.id)
    .join(',')
}

let permShellSignature = permShellSignatureOf()

// 权限 URN 与组件目录同一份快照：加载完成、换号或管理员补授权后刷新，才重建应用表。
// 只在不同权限组合之间重建，避免目录抖动把整张表反复换引用。
subscribeWidgetCatalog(() => {
  const next = permShellSignatureOf()
  if (next === permShellSignature) return
  permShellSignature = next
  rebuild()
})

// 首次求值：还没有目录、也没有快捷方式，桌面就是内置清单
rebuild()

/** Dock 固定栏的默认成员；用户可以右键改，存在 localStorage */
export const DEFAULT_PINNED = [
  'gateway',
  'msg',
  'alarm',
  'dbz',
  'syn',
  'api',
  'settings',
  'platform',
  'about',
]
