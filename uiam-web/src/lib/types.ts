/**
 * 与 uiam-svr 的接口契约。
 *
 * 这里的字段名不是猜的：`#[crud_dto]` / `#[vo]` 统一按 camelCase 序列化，
 * `u64` 字段会被包成 `U64` 序列化成**字符串**（防 JS 精度丢失），
 * 所以 id / gatewayId / listenerId 一律是 `string`，不要当数字算。
 */

export interface SiteConfig {
  name: string
  icon: string
}

/** 后端原始站点配置：null 表示对应 option 未配置，由前端应用部署兜底。 */
export interface SiteConfigRemote {
  name: string | null
  icon: string | null
}

/** 统一响应信封：`result === 1` 才是成功 */
export interface Ro<T> {
  result: number
  msg: string
  timestamp: string
  extra?: T
}

/** 五个实体共有的审计字段 */
export interface Audit {
  id: string
  createrId: string
  createMs: string
  updaterId: string
  updateMs: string
}

/** 网关实例：一个实例 = Consul KV 里的一个 key */
export interface Gateway extends Audit {
  code: string
  name: string
  consulKey: string
  extraToml?: string | null
  opsJson?: string | null
  staticJson?: string | null
  upstreamErrorJson?: string | null
  /** 实例级认证配置（gatex [auth] 的 JSON 形态） */
  authJson?: string | null
  /** 开放 API 全局参数；授权与规则在独立接口维护 */
  openApiJson?: string | null
  remark?: string | null
  enabled: boolean
}

/** 监听器：kind 1=Http（渲染进 listeners）2=Tcp（渲染进 tcp-listeners） */
export interface Listener extends Audit {
  gatewayId: string
  kind: number
  sortNo: number
  addrsJson: string
  remark?: string | null
  enabled: boolean
}

/** 路由：顺序即语义，sort_no 小的先匹配 */
export interface Route extends Audit {
  listenerId: string
  sortNo: number
  name: string
  matcherJson: string
  toJson: string
  logJson?: string | null
  /** 响应过滤器（JSON 文本）：redirect / html-base / html-replace */
  filtersJson?: string | null
  /** 上游超时覆盖（JSON 文本）：connect / total-connect / read / write / idle，空 = 全用全局默认 */
  timeoutJson?: string | null
  /** 限流（JSON 文本）：qps / burst / per-user，空 = 不限流；桶在网关进程内，是每副本限流 */
  limitJson?: string | null
  /** 旧开放 API 协议；有值即 access-policy=api，空 = 普通用户访问策略 */
  apiJson?: string | null
  /** 桌面应用认证绑定的稳定应用编码；空 = 不绑定 */
  appCode?: string | null
  /**
   * 身份模式：
   * - `inherit` / 空：随实例 `[auth] pass-identity-default`
   * - `passthrough`：保留客户端自带的 `X-User-Id`（Java 旧应用）
   * - `optional`：先剥后认，认不出用兜底账号（Rust 新应用）
   */
  identityMode?: string | null
  /** 认证：true = 要令牌，false = 显式不认证，null = 随实例默认 */
  auth: boolean | null
  enabled: boolean
}

/** 负载均衡器：name 被路由的 `to.type = "LoadBalancer"` 按名字引用 */
export interface Balancer extends Audit {
  gatewayId: string
  name: string
  configJson: string
  remark?: string | null
  enabled: boolean
}

/** 发布版本：content 是渲染出的完整 TOML，回滚时原样重推 */
export interface Release extends Audit {
  gatewayId: string
  version: number
  content: string
  checksum: string
  /** 发布时填写的一句话说明；回滚记录由服务端自动写「回滚自 vX」 */
  remark?: string | null
  pushed: boolean
  pushedMs?: number | null
}

/** 渲染预览：只渲染不落库、不推 KV */
export interface RenderPreview {
  gatewayId: string
  toml: string
  checksum: string
  httpListeners: number
  tcpListeners: number
  routes: number
  tcpRoutes: number
  balancers: number
  structuralChange: string | null
  warnings: string[]
}

/** 发布 / 回滚结果 */
export interface PublishResult {
  gatewayId: string
  releaseId: string
  version: number
  checksum: string
  pushed: boolean
  skipped: boolean
  consulKey: string
  modifyIndex: number | null
  structuralChange: string | null
  warnings: string[]
}

/**
 * 批量发布里单个实例的结论。
 *
 * `status` 是机器可读的枚举，`message` 是给人看的一句话——同一状态在不同原因下
 * 要说不同的话（「装不起来」有几十种原因），所以正文不能靠状态码拼。
 *
 * - published / skipped：真发布了 / 内容一致没动
 * - would-publish / would-restart / up-to-date：预检结论
 * - failed：预检或发布失败
 */
export interface BatchPublishItem {
  gatewayId: string
  name: string
  consulKey: string
  status: string
  version: number | null
  checksum: string | null
  message: string
}

/** 批量发布结果：没有整体成功/失败，结论逐条给 */
export interface BatchPublishResult {
  dryRun: boolean
  items: BatchPublishItem[]
  published: number
  skipped: number
  failed: number
  warnings: string[]
}

/**
 * 单个网关副本的生效情况。
 *
 * 由网关自己写进配置中心（`{consulKey}.applied/{instance}`），管理面只读——
 * 发布接口只能保证 KV 写成功，真正生效与否只有各副本自己知道。
 */
export interface GatewayReceipt {
  instance: string
  version: string
  /** 正在服务的那一份配置的原文摘要（与 releaseChecksum 同源，可直接比） */
  contentChecksum: string | null
  appliedAtMs: number
  reportedAtMs: number
  /** 回执年龄（毫秒），服务端算好，避免两边时钟不一致时前端减出负数 */
  ageMs: number
  pending: boolean
  configState: string
  configStateReason: string | null
  /** applied / pending / load-failed / mismatched / stale */
  status: string
  /** 一句话中文解释，直接显示 */
  detail: string
}

/** 一个实例整体的生效情况；summary 为 all / partial / none */
export interface GatewayReceipts {
  gatewayId: string
  consulKey: string
  releaseVersion: number | null
  releaseChecksum: string | null
  summary: string
  instances: GatewayReceipt[]
  warnings: string[]
}

/** 监听地址：`{ addr, tls? }`，tls 里是证书路径（私钥不进库） */
export interface ListenerAddr {
  addr: string
  tls?: { cert?: string; key?: string } | null
}

/** 新建 / 修改网关时提交的载荷（id 为空表示新增） */
export interface GatewayPayload {
  id?: string
  code: string
  name: string
  consulKey: string
  extraToml?: string | null
  opsJson?: string | null
  staticJson?: string | null
  upstreamErrorJson?: string | null
  /** 实例级认证配置（gatex [auth] 的 JSON 形态） */
  authJson?: string | null
  /** 开放 API 全局参数；授权与规则在独立接口维护 */
  openApiJson?: string | null
  remark?: string | null
  enabled: boolean
}

export interface ListenerPayload {
  id?: string
  gatewayId: string
  kind: number
  sortNo: number
  addrsJson: string
  remark?: string | null
  enabled: boolean
}

export interface RoutePayload {
  id?: string
  listenerId: string
  /** 排序值由后端按监听器分组自动维护，写入时不提交；仅在 reorder 接口按整组 id 提交 */
  sortNo?: number
  name: string
  matcherJson: string
  toJson: string
  logJson?: string | null
  filtersJson?: string | null
  timeoutJson?: string | null
  limitJson?: string | null
  apiJson?: string | null
  appCode?: string | null
  /** 身份模式：null = 随实例默认，passthrough = 透传客户端头，optional = 可选认证 */
  identityMode?: string | null
  auth: boolean | null
  enabled: boolean
}

export interface BalancerPayload {
  id?: string
  gatewayId: string
  name: string
  configJson: string
  remark?: string | null
  enabled: boolean
}

/** adm 组织的最小展示信息；开放 API 授权只保存 orgId */
export interface OrgOption {
  id: string
  name: string
  fullName?: string | null
  enabled?: boolean
}

/** 旧开放 API 授权；服务端从不返回 privateKey */
export interface OpenApiCredential extends Audit {
  gatewayId: string
  orgId?: string | null
  code: string
  signUserId: string
  publicKey: string
  sortOrder: number
  enabled: boolean
  /** 重放防护开关；默认关闭，与旧行为一致 */
  replayProtect: boolean
  /** 允许的请求时间偏差（毫秒）；0 表示不校验 */
  replayWindowMs: number
  remark?: string | null
}

export interface OpenApiCredentialPayload {
  id?: string
  gatewayId: string
  orgId?: string | null
  code: string
  signUserId: string
  publicKey: string
  /** 编辑时留空 = 保留原私钥；显式 null = 清除 */
  privateKey?: string | null
  sortOrder: number
  /** 仅列表行内启停时提交；新增由数据库默认值兜底，编辑表单不提交 */
  enabled?: boolean
  /** 重放防护开关；不传则沿用库里的值 */
  replayProtect?: boolean
  /** 允许的请求时间偏差（毫秒）；0 表示不校验 */
  replayWindowMs?: number
  remark?: string | null
}

export interface OpenApiRule extends Audit {
  gatewayId: string
  credentialId?: string | null
  resourceCode: string
  scope: 'credential' | 'route_credential' | 'global' | string
  method?: string | null
  path?: string | null
  quantity: number
  timeCycle: number
  enabled: boolean
  remark?: string | null
}

export interface OpenApiRulePayload {
  id?: string
  gatewayId: string
  credentialId?: string | null
  resourceCode: string
  scope: string
  method?: string | null
  path?: string | null
  quantity: number
  timeCycle: number
  /** 仅列表行内启停时提交；新增由数据库默认值兜底，编辑表单不提交 */
  enabled?: boolean
  remark?: string | null
}

/** 独立维护的开放 API 路由（对齐旧 ADM_API_ROUTE） */
export interface OpenApiRoute extends Audit {
  gatewayId: string
  listenerId: string
  /** 同监听器内的顺序；渲染时排在普通路由之后 */
  sortOrder: number
  name: string
  srcMethod: string
  srcUri: string
  destAddr: string
  destMethod: string
  destUri: string
  isBody: boolean
  enabled: boolean
  remark?: string | null
}

export interface OpenApiRoutePayload {
  id?: string
  gatewayId: string
  listenerId: string
  sortOrder?: number
  name: string
  srcMethod: string
  srcUri: string
  destAddr: string
  destMethod: string
  destUri: string
  isBody: boolean
  enabled?: boolean
  remark?: string | null
}

/** gatex 上报的一条开放 API 调用日志 */
export interface OpenApiCallLog {
  id: string
  gatewayCode: string
  authCode?: string | null
  method: string
  srcUri: string
  destUri?: string | null
  result: number
  success: boolean
  httpStatus?: number | null
  costMs: number
  requestId?: string | null
  msg?: string | null
  /** 后端 U64 序列化为字符串；格式化前必须先转 Number */
  createMs: string | number
}

export interface OpenApiCallLogPage {
  total: number
  page: number
  pageSize: number
  rows: OpenApiCallLog[]
}

export interface OpenApiCallLogQuery {
  gatewayCode: string
  authCode?: string
  method?: string
  success?: boolean
  fromMs?: number
  toMs?: number
  page?: number
  pageSize?: number
}

export interface OpenApiDebugPayload {
  gatewayId: string
  credentialId: string
  baseUrl: string
  method?: string
  path: string
  bizParam?: unknown
  isBody?: boolean
}

export interface OpenApiDebugResult {
  requestMethod: string
  requestUrl: string
  requestApiTo: unknown
  responseStatus: number
  responseBody: string
  responseJson?: unknown
  responseBizParam?: unknown
  signatureOk?: boolean | null
  costMs: number
  note?: string | null
}

/**
 * 导入现有 TOML 的载荷。
 *
 * `dryRun` 默认 `false` 但界面上**永远先跑一次预演**：导入是整段替换，
 * 库里多一条少一条路由都不会报错，只有预演能提前看见。
 */
export interface GatewayImportPayload {
  toml: string
  /** 顺带把实例的 consulKey 改成这个值；不传则保持原值 */
  consulKey?: string | null
  dryRun: boolean
}

/** 导入结果：拆出多少、跟线上 KV 是否一致、有没有要人看一眼的地方 */
export interface GatewayImportResult {
  gatewayId: string
  dryRun: boolean
  applied: boolean
  httpListeners: number
  tcpListeners: number
  httpRoutes: number
  tcpRoutes: number
  balancers: number
  consulKey: string
  checksum: string
  /** 导入后渲染出的完整 TOML（就是发布会写进 KV 的那份字节流） */
  toml: string
  kvChecked: boolean
  /** true=库里与线上一致（发布不改行为）；false=看 kvDiff；null=没比对 */
  kvMatches: boolean | null
  kvDiff: string[]
  warnings: string[]
}

/** 线上配置原文：导入弹窗第一步「从 Consul 读取」的返回 */
export interface GatewayImportSource {
  gatewayId: string
  consulKey: string
  fullKey: string
  found: boolean
  content: string
  /** Consul 的 ModifyIndex（普通 u64，不是 U64 包装，所以是数字） */
  modifyIndex: number | null
  note: string | null
}

/** 目录里的一条接口：`state` 是与权限登记表对账的结论 */
export interface ApiCatalogRoute {
  svc: string
  module: string
  method: string
  shape: string
  template: string
  operationId: string
  summary: string | null
  tags: string[]
  /** typed=有 schema；route=只有路由；registry=只在登记表里 */
  source: 'typed' | 'route' | 'registry'
  /**
   * ok=已登记；uncovered=代码有登记无；stale=登记有代码无；
   * drift=注解写了路由没注册；unknown=登记表没拉到；
   * retired=已退役墓碑（登记表 state=stale，perm-sync 停用后留下的历史行）
   */
  state: 'ok' | 'uncovered' | 'stale' | 'drift' | 'unknown' | 'retired'
  accessPolicy: string | null
  /** 关键字命中的字段名（最多 3 个）：解释"这条路里没有这个词，为什么出现" */
  hitFields?: string[]
}

/** 一个服务的目录概况 */
export interface ApiCatalogService {
  key: string
  title: string
  version: string
  reachable: boolean
  error: string | null
  /** 权限登记表里的归属服务名（svc_code），如 adm 对应 adm-svr；无登记行为 null */
  registrySvc: string | null
  total: number
  typed: number
  placeholder: number
  stale: number
  uncovered: number
  /** 已登记 */
  ok: number
  /** 登记表没拉到、无法判定 */
  unknown: number
  /** 注解漂移：`#[utoipa::path]` 有、`#[router]` 没注册 */
  drift: number
  /** 已退役墓碑：历史存在、已停用，不计入 total */
  retired: number
}

/** 目录统计（叠加当前筛选，忽略状态条件） */
export interface ApiCatalogStats {
  total: number
  typed: number
  ok: number
  uncovered: number
  stale: number
  unknown: number
  drift: number
  retired: number
}

/** 目录概况 */
export interface ApiCatalogOverview {
  generatedAt: number
  ageMs: number
  registryError: string | null
  services: ApiCatalogService[]
  total: number
  typed: number
  placeholder: number
  coverage: number
  ok: number
  uncovered: number
  stale: number
  unknown: number
  /** 注解漂移总数，不计入 total / coverage */
  drift: number
  /** 已退役墓碑总数，不计入 total / coverage，也不算待办 */
  retired: number
}

/** 分页结果 */
export interface ApiCatalogPage {
  total: number
  page: number
  pageSize: number
  rows: ApiCatalogRoute[]
}

/** 单个操作的完整契约：`operation` 是 OpenAPI 原文节点 */
export interface ApiCatalogDetail {
  svc: string
  operationId: string
  method: string
  shape: string
  template: string
  state: string
  accessPolicy: string | null
  operation: Record<string, unknown>
  /** 该操作引用到的 schema 闭包：名 → `components.schemas` 定义 */
  schemas: Record<string, Record<string, unknown>>
}

/**
 * 目录查询条件。
 *
 * 固定字段之外还允许 `buildColumnFilterParams` 生成的 `字段-op` / `字段-0` 等列筛选参数，
 * 拼请求时原样带上；`orderBy` 会转成框架约定的 `_orderBy`。
 */
export interface ApiCatalogQuery {
  svc?: string
  module?: string
  method?: string
  keyword?: string
  state?: string
  source?: string
  page?: number
  pageSize?: number
  orderBy?: string
  [key: string]: string | number | boolean | undefined | null
}
