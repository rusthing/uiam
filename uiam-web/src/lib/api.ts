/**
 * 接口层：一个 `request` + 一组按实体分好的端点。
 *
 * ## 为什么不用 axios / react-query
 *
 * 一共 6 个实体的 CRUD 加 3 个动作接口，请求逻辑不到 100 行；多一层依赖换来的是
 * 又一个要跟着版本升级的包。这里只把三件容易写错的事收口：
 *
 * 1. **`X-User-Id` 必带**——uiam 的写接口没有它会直接 400，而审计就落在这个 id 上；
 * 2. **`result !== 1` 也算失败**——HTTP 200 也可能是业务失败，只看 status 会静默吞错；
 * 3. **`msg` 是给人看的**——服务端把「为什么要重启」「哪个负载均衡器不存在」写在
 *    `msg` 里，直接抛给调用方展示，前端不要自己编一句「操作失败」盖掉它。
 *
 * ## 前缀只在这里拼一次
 *
 * 下面每个端点的 `path` 都写 **uiam-svr 自己认的路径**（`/uiam/gateway/list`），
 * 服务名前缀由 `VITE_API_BASE` 提供、只在 `request` 里拼一次：
 *
 * | 环境 | VITE_API_BASE | 实际请求 |
 * |---|---|---|
 * | 开发 | 留空（vite 把 `/uiam` 直反代到 9002） | `/uiam/gateway/list` |
 * | 生产 | `/uiam-svr`（网关前缀路由 + StripPrefix） | `/uiam-svr/uiam/gateway/list` |
 *
 * 别把前缀写进各端点的 path：那样开发态会变成 `/uiam/uiam/...`，而且换一次前缀
 * 要改二十几处，迟早漏掉一个。
 */
import type {
  ApiCatalogDetail,
  ApiCatalogOverview,
  ApiCatalogStats,
  ApiCatalogPage,
  ApiCatalogQuery,
  Balancer,
  BalancerPayload,
  Gateway,
  GatewayImportPayload,
  GatewayImportResult,
  GatewayImportSource,
  BatchPublishResult,
  GatewayPayload,
  GatewayReceipts,
  Listener,
  ListenerPayload,
  OpenApiCredential,
  OpenApiCredentialPayload,
  OpenApiCallLogPage,
  OpenApiCallLogQuery,
  OpenApiDebugPayload,
  OpenApiDebugResult,
  OpenApiRoute,
  OpenApiRoutePayload,
  OpenApiRule,
  OpenApiRulePayload,
  OrgOption,
  PublishResult,
  Release,
  RenderPreview,
  Ro,
  Route,
  RoutePayload,
  SiteConfig,
  SiteConfigRemote,
} from './types'
import { rememberListResponse } from './list-meta'
import { readSession, authHeaders } from './auth-core'
import { verifyAndLock } from './session-lock'
import { personalCredentialWritePath } from './appAccessWriteContract'

const OPERATOR_KEY = 'uiam-operator-id'

/**
 * 接口服务名前缀（去掉结尾斜杠，避免拼出 `//uiam/gateway`）。
 *
 * 值来自 `.env.development` / `.env.production`，见文件头那张表。留空是合法值，
 * 表示「同源、路径本身就是 uiam-svr 认的路径」。
 */
export const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '')

/**
 * adm 的服务名前缀：应用目录、验签公钥这些「别家服务」的接口走它。
 *
 * 生产 `VITE_ADM_API_BASE=/adm-rs-svr`（与 `VITE_AUTH_BASE` 同一个服务前缀，
 * 只是这里不带 `/adm`——目录自己的路径就是 `/adm/app/directory`）；
 * 开发留空，vite 把 `/adm` 反代到本机 adm-svr（9007）。
 *
 * 与 `API_BASE` 分开是因为它们指向**不同的服务**：混用一个变量，改 uiam 的
 * 前缀会顺手把 adm 的请求打错地方。
 */
export const ADM_API_BASE = (import.meta.env.VITE_ADM_API_BASE ?? '').replace(/\/+$/, '')

/** adm 个人应用凭证状态；不含密码、token 或密文。 */
export interface MyAppAccessStatus {
  appId: string
  appCode: string
  adapter: string
  openMode: 'iframe' | 'external' | string
  personalEnabled: boolean
  sharedEnabled: boolean
  allowSharedFallback: boolean
  sharedConfigured: boolean
  personalConfigured: boolean
  personalUsername?: string | null
  personalLastTestStatus?: string | null
  personalLastTestMessage?: string | null
  /** 本人凭证行 ID/版本；未创建时为 "0"。滚动发布期间旧 adm 可能不返回。 */
  personalCredentialId?: string
  personalCredentialVersion?: string
}

/**
 * 当前登录用户的应用凭证自助接口。
 * 与目录一样走 adm 服务前缀；用户身份由 adm 会话/网关注入，不接受他人 userId。
 */
export interface MyLegacyCredential {
  appId: string
  appCode: string
  appName: string
  personalCredentialId: string
  personalCredentialVersion: string
  enabled: boolean
}

export const myAppAccessApi = {
  legacy: async (): Promise<MyLegacyCredential[]> => {
    const res = await fetch(`${ADM_API_BASE}/adm/my/app-access?legacy=true`, {
      method: 'GET',
      credentials: 'include',
      headers: authHeaders(),
    })
    return admResult<MyLegacyCredential[]>(res)
  },
  status: async (appCode: string): Promise<MyAppAccessStatus> => {
    const res = await fetch(
      `${ADM_API_BASE}/adm/my/app-access?appCode=${encodeURIComponent(appCode)}`,
      { method: 'GET', credentials: 'include', headers: authHeaders() },
    )
    return admResult<MyAppAccessStatus>(res)
  },
  save: async (
    appId: string,
    body: {
      username: string | null
      secret?: string
      expectedCredentialId: string
      expectedCredentialVersion: string
    },
  ): Promise<void> => {
    const res = await fetch(
      `${ADM_API_BASE}${personalCredentialWritePath(appId)}`,
      {
        method: 'PUT',
        credentials: 'include',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    await admResult<unknown>(res)
  },
  remove: async (
    appId: string,
    expected?: { credentialId: string; credentialVersion: string },
  ): Promise<void> => {
    const query = expected
      ? `?${new URLSearchParams({
          expectedCredentialId: expected.credentialId,
          expectedCredentialVersion: expected.credentialVersion,
        }).toString()}`
      : ''
    const res = await fetch(
      `${ADM_API_BASE}${personalCredentialWritePath(appId)}${query}`,
      { method: 'DELETE', credentials: 'include', headers: authHeaders() },
    )
    await admResult<unknown>(res)
  },
}

async function admResult<T>(res: Response): Promise<T> {
  const text = await res.text()
  let payload: (Ro<T> & { code?: string }) | undefined
  try {
    payload = text ? (JSON.parse(text) as Ro<T> & { code?: string }) : undefined
  } catch {
    throw new ApiError(text.slice(0, 200) || `HTTP ${res.status}`, res.status)
  }
  if (res.status === 401 || payload?.code === 'ADM00005') {
    await verifyAndLock(`HTTP ${res.status} my app access`)
    throw new SessionExpiredError()
  }
  if (!res.ok || !payload || payload.result !== 1) {
    throw new ApiError(payload?.msg || `请求失败（HTTP ${res.status}）`, res.status)
  }
  return payload.extra as T
}

/**
 * OSS 的服务名前缀。生产由网关路由 `/oss-rs-svr`；开发态 Vite 同时提供
 * `/oss-svr`（剥前缀）与 `/oss`（原样）代理，默认用后者直连本机 9840。
 */
export const OSS_API_BASE = (import.meta.env.VITE_OSS_API_BASE ?? (import.meta.env.PROD ? '/oss-rs-svr' : '')).replace(/\/+$/, '')

/** 前缀 + 服务内部路径。`path` 一定以 `/` 开头。 */
function withBase(path: string): string {
  return `${API_BASE}${path}`
}

/** 当前操作者 ID。一期没有登录，用一个人工填的数字顶替，落 localStorage。 */
export function getOperatorId(): string {
  return localStorage.getItem(OPERATOR_KEY) || '1'
}

export function setOperatorId(id: string) {
  localStorage.setItem(OPERATOR_KEY, id)
}

/** 接口错误：`status` 是 HTTP 状态，`detail` 是服务端 `detail` 字段（如果有） */
export class ApiError extends Error {
  status: number
  detail?: string

  constructor(message: string, status: number, detail?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

/**
 * 会话已失效时抛的错：`message` 故意留空。
 *
 * 调用方清一色 `toast.error((e as ApiError).message)`，空消息被 Toast 直接丢弃，
 * 于是锁屏的过程在界面上是安静的——这时候用户该看到的是锁屏，不是一条「登录已
 * 过期」的浮层。真正的提示由锁屏本身承担。
 */
export class SessionExpiredError extends ApiError {
  constructor() {
    super('', 401)
    this.name = 'SessionExpiredError'
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-User-Id': getOperatorId() }
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  let res: Response
  try {
    res = await fetch(withBase(path), {
      method,
      // 认证走 adm 下发的 HttpOnly Cookie，浏览器只在带凭据时才会自动附带
      credentials: "include",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (e) {
    throw new ApiError(`连不上 uiam-svr（${withBase(path)}）：${(e as Error).message}`, 0)
  }

  const text = await res.text()
  // `code` 是网关拒绝时给的原因码（`session_expired` / `invalid_token`），
  // 只在这里读，不进 `Ro`：业务接口正常返回时没有这个字段
  let payload: (Ro<T> & { detail?: string; code?: string }) | undefined
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      // 非 JSON（比如网关返回的 404 页面）：把原文截一段带出去，比「未知错误」有用
      throw new ApiError(text.slice(0, 200) || `HTTP ${res.status}`, res.status)
    }
  }

  // 401 / ADM00005 有两种可能：会话真的没了，或这条路由的访问策略配错了。
  // 不自己猜——问网关那次只读的 TTL 探针，它是唯一真值；确认没了才锁屏。
  if (res.status === 401 || payload?.code === 'ADM00005') {
    await verifyAndLock(`HTTP ${res.status} ${method} ${path}`)
    // 没锁上说明会话还在：按普通错误抛，让服务端的说法照常显示
    if (readSession()) {
      throw new ApiError(
        payload?.msg || `没有访问权限（HTTP ${res.status}）`,
        res.status,
        payload?.detail,
      )
    }
    throw new SessionExpiredError()
  }

  if (!res.ok) {
    throw new ApiError(payload?.msg || `HTTP ${res.status}`, res.status, payload?.detail)
  }
  if (payload && payload.result !== 1) {
    throw new ApiError(payload.msg || '操作失败', res.status, payload.detail)
  }
  if (method === 'GET' && payload) rememberListResponse(payload.extra, withBase(path))
  return payload?.extra as T
}

/**
 * 上传站点图标到 OSS 的 img 桶，返回不带服务前缀的规范预览路径。
 * 文件 part 必须最后追加，这是 OSS 逐字段读取接口的约定。
 */
export async function uploadSiteIcon(file: File): Promise<string> {
  const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? ''
  const form = new FormData()
  form.append('fileName', ext ? `site-icon-${Date.now()}.${ext}` : `site-icon-${Date.now()}`)
  form.append('file', file)

  const headers = new Headers(authHeaders())
  headers.set('X-User-Id', getOperatorId())

  let res: Response
  try {
    res = await fetch(`${OSS_API_BASE}/oss/file/upload/img`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: form,
    })
  } catch (e) {
    throw new ApiError(`连不上对象存储：${(e as Error).message}`, 0)
  }

  const text = await res.text()
  let payload: { result?: number; msg?: string; extra?: { previewUrl?: string } } | undefined
  try {
    payload = text ? JSON.parse(text) : undefined
  } catch {
    throw new ApiError(text.slice(0, 200) || `HTTP ${res.status}`, res.status)
  }
  if (!res.ok || !payload || payload.result !== 1) {
    throw new ApiError(payload?.msg || `图标上传失败（HTTP ${res.status}）`, res.status)
  }
  const preview = payload.extra?.previewUrl
  if (!preview) throw new ApiError('图标已上传，但对象存储没有返回预览地址', res.status)
  return preview
}

/**
 * 框架统一检索端点 `/{entity}/search/page` 的返回体。
 *
 * `total` 是**命中总数**（不是当页条数），分页器必须用它，否则页码算不出来。
 */
export interface PageRx<T> {
  pageNum?: number
  total: number
  list: T[] | null
}

/** 检索参数：`_page` / `_size` / `_orderBy` 是框架全局参数，其余按 `字段` 或 `字段-op` 传 */
export type PageQuery = Record<string, string | number | boolean | undefined | null>

/**
 * 服务端分页检索。
 *
 * ## 为什么必须走这个端点
 *
 * `/list` 是「把整张表拿回来」，前端再 slice 就是本地分页：条数一多页面先卡在
 * 一次几万行的响应上，而列筛选只能在**当页**里过，工具栏还显示着服务端的总数——
 * 那是假的。`/search/page` 由后端按 `_page`/`_size` 取一页，条件也由后端算，
 * 两边口径同一套（`字段` 等值、`字段-op` 运算符）。
 *
 * ## 参数命名
 *
 * 这里传的是**数据库列名**（`gateway_id`、`create_ms`），不是 `/list` 那套 DTO
 * 的 camelCase：`/list` 由 serde 反序列化 DTO，`/search/page` 由
 * `SearchParams::from_query` 解析列名。两套别有用心地不同，混用会「条件静默不生效」。
 */
export function searchPage<T>(path: string, params: PageQuery): Promise<{ list: T[]; total: number }> {
  return request<PageRx<T> | null>('GET', `${path}/search/page` + qs(params)).then((rx) => ({
    list: rx?.list ?? [],
    total: Number(rx?.total ?? 0),
  }))
}

/** 列筛选「数据库值筛选」返回的单个值（`count` 仅在开启 `_withCount` 时返回）。 */
export interface ColumnValueItem {
  value: string
  count?: number
}

/** `{path}/search/values` 响应：某列在当前数据范围下的去重值清单。 */
export interface ColumnValuesResult {
  field: string
  values: ColumnValueItem[]
  hasEmpty: boolean
  truncated: boolean
}

/**
 * 列筛选「数据库值筛选」：`GET {path}/search/values`。
 *
 * 参数与 `searchPage` 同口径，额外带 `_field`（须在 DTO `@values` 白名单）、
 * 可选 `_value` 值关键字、`_limit`、`_withCount=1`。
 */
export function searchValues(path: string, params: PageQuery): Promise<ColumnValuesResult> {
  return request<ColumnValuesResult | null>('GET', `${path}/search/values` + qs(params)).then(
    (rx) => rx ?? { field: '', values: [], hasEmpty: false, truncated: false },
  )
}

/** 检索但不分页：用于下拉、版本号清单这类「只要一小撮元数据」的场合 */
export function searchList<T>(path: string, params: PageQuery): Promise<T[]> {
  return request<T[] | null>('GET', `${path}/search/list` + qs(params)).then((rows) => rows ?? [])
}

/** 列表类接口返回的 `extra` 就是数组本身 */
function listOf<T>(path: string) {
  return request<T[] | null>('GET', path).then((data) => data ?? [])
}

/** 查询串：`?gatewayId=1&listenerId=2`，跳过空值 */
function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export const api = {
  site: {
    get: () => request<SiteConfigRemote>('GET', '/uiam/site/public'),
    save: (payload: SiteConfig) => request<SiteConfigRemote>('PUT', '/uiam/site', payload),
  },
  gateway: {
    list: () => listOf<Gateway>('/uiam/gateway/list'),
    listEnabled: () => listOf<Gateway>('/uiam/gateway/list' + qs({ enabled: true })),
    get: (id: string) => request<Gateway>('GET', `/uiam/gateway/${id}`),
    add: (p: GatewayPayload) => request<Gateway>('POST', '/uiam/gateway', p),
    update: (p: GatewayPayload) => request<Gateway>('PUT', '/uiam/gateway', p),
    remove: (id: string) => request<unknown>('DELETE', `/uiam/gateway/${id}`),
  },
  listener: {
    listByGateway: (gatewayId: string) =>
      listOf<Listener>('/uiam/gateway-listener/list' + qs({ gatewayId })),
    add: (p: ListenerPayload) => request<Listener>('POST', '/uiam/gateway-listener', p),
    update: (p: ListenerPayload) => request<Listener>('PUT', '/uiam/gateway-listener', p),
    remove: (id: string) => request<unknown>('DELETE', `/uiam/gateway-listener/${id}`),
  },
  route: {
    listByListener: (listenerId: string) =>
      listOf<Route>('/uiam/gateway-route/list' + qs({ listenerId })),
    add: (p: RoutePayload) => request<Route>('POST', '/uiam/gateway-route', p),
    update: (p: RoutePayload) => request<Route>('PUT', '/uiam/gateway-route', p),
    remove: (id: string) => request<unknown>('DELETE', `/uiam/gateway-route/${id}`),
    /** 重排：提交同一监听器下全部路由的 id 顺序，后端按序写回 sort_no=1..n */
    reorder: (ids: string[]) => request<number>('POST', '/uiam/gateway-route/reorder', { ids }),
  },
  balancer: {
    listByGateway: (gatewayId: string) =>
      listOf<Balancer>('/uiam/gateway-balancer/list' + qs({ gatewayId })),
    add: (p: BalancerPayload) => request<Balancer>('POST', '/uiam/gateway-balancer', p),
    update: (p: BalancerPayload) => request<Balancer>('PUT', '/uiam/gateway-balancer', p),
    remove: (id: string) => request<unknown>('DELETE', `/uiam/gateway-balancer/${id}`),
  },
  openApiCredential: {
    listByGateway: (gatewayId: string) =>
      listOf<OpenApiCredential>('/uiam/open-api-credential/list' + qs({ gatewayId })),
    add: (p: OpenApiCredentialPayload) =>
      request<OpenApiCredential>('POST', '/uiam/open-api-credential', p),
    update: (p: OpenApiCredentialPayload) =>
      request<OpenApiCredential>('PUT', '/uiam/open-api-credential', p),
    remove: (id: string) => request<unknown>('DELETE', `/uiam/open-api-credential/${id}`),
  },
  openApiRule: {
    listByGateway: (gatewayId: string) =>
      listOf<OpenApiRule>('/uiam/open-api-rule/list' + qs({ gatewayId })),
    add: (p: OpenApiRulePayload) => request<OpenApiRule>('POST', '/uiam/open-api-rule', p),
    update: (p: OpenApiRulePayload) => request<OpenApiRule>('PUT', '/uiam/open-api-rule', p),
    remove: (id: string) => request<unknown>('DELETE', `/uiam/open-api-rule/${id}`),
  },
  openApiRoute: {
    listByGateway: (gatewayId: string) =>
      listOf<OpenApiRoute>('/uiam/open-api-route/list' + qs({ gatewayId })),
    add: (p: OpenApiRoutePayload) => request<OpenApiRoute>('POST', '/uiam/open-api-route', p),
    update: (p: OpenApiRoutePayload) => request<OpenApiRoute>('PUT', '/uiam/open-api-route', p),
    remove: (id: string) => request<unknown>('DELETE', `/uiam/open-api-route/${id}`),
    reorder: (ids: string[]) => request<number>('POST', '/uiam/open-api-route/reorder', { ids }),
  },
  openApiLog: {
    page: (query: OpenApiCallLogQuery) =>
      request<OpenApiCallLogPage>('GET', '/uiam/open-api-call-log/page' + qs({ ...query })),
  },
  openApi: {
    debug: (payload: OpenApiDebugPayload) =>
      request<OpenApiDebugResult>('POST', '/uiam/open-api-debug/run', payload),
  },
  /** 开放 API 授权按 orgId 关联 adm 组织；读取失败时由调用方降级显示 authCode */
  org: {
    list: async (): Promise<OrgOption[]> => {
      const res = await fetch(`${ADM_API_BASE}/adm/org/list`, {
        credentials: 'include',
        headers: { Accept: 'application/json', 'X-User-Id': getOperatorId() },
      })
      if (!res.ok) throw new ApiError(`读取组织列表失败（HTTP ${res.status}）`, res.status)
      const payload = (await res.json()) as Ro<OrgOption[]>
      if (payload.result !== 1) {
        throw new ApiError(payload.msg || '读取组织列表失败', 200)
      }
      return Array.isArray(payload.extra) ? payload.extra : []
    },
  },
  release: {
    /** 历史版本：按版本号倒序（服务端不保证顺序，前端自己排） */
    listByGateway: async (gatewayId: string) => {
      const rows = await listOf<Release>('/uiam/gateway-release/list' + qs({ gatewayId }))
      return rows.sort((a, b) => b.version - a.version)
    },
    get: (id: string) => request<Release>('GET', `/uiam/gateway-release/${id}`),
  },
  publish: {
    preview: (gatewayId: string) =>
      request<RenderPreview>('GET', `/uiam/gateway/render-preview/${gatewayId}`),
    publish: (
      gatewayId: string,
      opts: {
        force: boolean
        confirmRestart: boolean
        /** 已确认 KV 里有手工改动、这次按库里的配置覆盖（服务端默认拒绝） */
        allowKvDrift: boolean
        remark?: string | null
      },
    ) => request<PublishResult>('POST', `/uiam/gateway/publish/${gatewayId}`, opts),
    rollback: (releaseId: string, opts: { confirmRestart: boolean }) =>
      request<PublishResult>('POST', `/uiam/gateway/rollback/${releaseId}`, opts),
    /**
     * 各副本的生效情况。
     *
     * 发布只保证 KV 写成功；这里读网关写回的回执，回答「到底生效了没有」。
     * 一次读一次 KV 前缀查询，没有后台轮询任务——前端按需刷新。
     */
    receipts: (gatewayId: string) =>
      request<GatewayReceipts>('GET', `/uiam/gateway/receipts/${gatewayId}`),
    /**
     * 批量发布：先全预检，再逐个发。
     *
     * `dryRun: true` 只预检（不写库、不写 KV），给出「会热更 / 会重启 /
     * 已是最新 / 装不起来」。预检有一项失败时整批都不动手——KV 没有事务，
     * 发出去了就撤不回。
     */
    publishBatch: (opts: {
      ids: string[]
      dryRun: boolean
      force: boolean
      confirmRestart: boolean
      /** 已确认某些实例的 KV 有手工改动、本批按库里的配置覆盖 */
      allowKvDrift: boolean
      remark?: string | null
    }) => request<BatchPublishResult>('POST', '/uiam/gateway/publish-batch', opts),
  },
  importToml: {
    /**
     * 把网关正在读的那份 TOML 从 Consul 拉出来。
     *
     * `found === false` 不是错误：key 不存在时后端仍返回 200，`note` 里说明原因。
     */
    source: (gatewayId: string, consulKey?: string) =>
      request<GatewayImportSource>(
        'GET',
        `/uiam/gateway/import/source/${gatewayId}` + qs({ consulKey }),
      ),
    /** `dryRun: true` 只校验不落库；正式导入会**整段替换**该实例的结构化数据 */
    run: (gatewayId: string, payload: GatewayImportPayload) =>
      request<GatewayImportResult>('POST', `/uiam/gateway/import/${gatewayId}`, payload),
  },
  apiCatalog: {
    /** 概况：各服务接口数、schema 覆盖率、三态计数；60 秒内复用同一份快照 */
    overview: () => request<ApiCatalogOverview>('GET', '/uiam/api-catalog/overview'),
    /**
     * 分页查接口。
     *
     * 服务、模块、方法、三态、来源是固定条件；列筛选的 `字段-op` / `字段-0` 与
     * 多字段排序 `_orderBy` 透传，由后端在同一份内存快照上过滤与排序，保证
     * 分页后的 total 与行集口径一致。
     */
    page: (query: ApiCatalogQuery) => {
      const { orderBy, ...rest } = query
      return request<ApiCatalogPage>(
        'GET',
        '/uiam/api-catalog/page' +
          qs({ ...rest, _orderBy: orderBy }),
      )
    },
    /** 统计卡计数：同一套筛选条件，但后端忽略 state 条件，一次给出全部状态桶 */
    stats: (query: ApiCatalogQuery) => {
      const { orderBy: _orderBy, page: _page, pageSize: _pageSize, ...rest } = query
      // state 条件不参与统计：卡片要同时展示所有状态桶，分子随其它筛选联动。
      const params: Record<string, string | number | boolean | undefined | null> = {}
      for (const [key, value] of Object.entries(rest)) {
        if (key === 'state' || key.startsWith('state-')) continue
        params[key] = value
      }
      return request<ApiCatalogStats>('GET', '/uiam/api-catalog/stats' + qs(params))
    },
    /** 单条详情：`operation` 是 OpenAPI 原文，前端按标准结构渲染 */
    detail: (method: string, shape: string, svc?: string) =>
      request<ApiCatalogDetail>(
        'GET',
        '/uiam/api-catalog/detail' + qs({ method, shape, svc }),
      ),
    /** 强制重建：发版后立刻要看新契约 */
    refresh: () => request<ApiCatalogOverview>('POST', '/uiam/api-catalog/refresh'),
  },
}
