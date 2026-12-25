use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// # 目录里的一条接口
///
/// 由各服务 `/{svc}/openapi.json` 的 `paths` 展开而来，一条 = 一个 `(方法, 路径)`。
/// `state` 是它与权限登记表（`adm_route_registry`）对账的结论。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiRouteVo {
    /// 服务键，如 `adm`
    pub svc: String,
    /// 模块键，路径第二段，如 `user`
    pub module: String,
    /// 请求方法，大写
    pub method: String,
    /// 路径形状，如 `/adm/user/{}`；与 `METHOD` 拼起来就是网关 URN
    pub shape: String,
    /// 原始路径模板，如 `/adm/user/{id}`
    pub template: String,
    /// 跨服务唯一标识：`{方法}:{形状}`
    pub operation_id: String,
    /// 摘要（来自 `#[ctrl]` 或 `#[utoipa::path]`）
    pub summary: Option<String>,
    /// 标签，通常是模块名
    pub tags: Vec<String>,
    /// `typed` / `route` / `registry`
    pub source: String,
    /// `ok`（登记有）/ `uncovered`（代码有、登记无）/ `stale`（登记有、代码无）/
    /// `drift`（注解写了、路由没注册）/ `unknown`（登记表本次没拉到）
    pub state: String,
    /// 登记表里的访问策略：`inherit` / `public` / `authn` / `authz` / `deny` / `api`
    pub access_policy: Option<String>,
    /// 关键字命中的字段名（最多 3 个，小写）
    ///
    /// 只有"靠字段名才命中"的行才非空——用来在列表里解释这条为什么出现，
    /// 否则搜 `alertLevel` 出来一堆路径里根本没有这个词的接口，看着像 bug。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hit_fields: Vec<String>,
}

/// # 一个服务的目录概况
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiServiceVo {
    /// 服务键
    pub key: String,
    /// 文档标题（`info.title`）
    pub title: String,
    /// 文档版本（`info.version`）
    pub version: String,
    /// 本次是否拉取成功
    pub reachable: bool,
    /// 拉取失败原因；成功时为 `null`
    pub error: Option<String>,
    /// 权限登记表里的归属服务名（`svc_code`），如 `adm` 前缀对应 `adm-svr`。
    /// 与路径前缀是两套命名空间：补声明、查登记表要按这个名字。
    /// 该服务还没有任何登记行时为 `null`。
    pub registry_svc: Option<String>,
    /// 接口总数
    pub total: u64,
    /// 有完整 schema 的操作数
    pub typed: u64,
    /// 只有路由、没有 schema 的操作数
    pub placeholder: u64,
    /// 登记表里有、代码里没有
    pub stale: u64,
    /// 代码里有、登记表里没有
    pub uncovered: u64,
    /// 已登记（代码与登记一致）
    pub ok: u64,
    /// 登记表本次没拉到、无法判定
    pub unknown: u64,
    /// 注解漂移：`#[utoipa::path]` 声明了、`#[router]` 没注册这个路径
    pub drift: u64,
    /// 已退役（墓碑）：登记表里 `state=stale`，perm-sync 停用后留下的历史行。
    /// 只在显式按 `state=retired` 查询时出现，不计入 `total` / 覆盖率，也不算待办。
    pub retired: u64,
}

/// # 目录统计（叠加当前筛选，供统计卡使用）
///
/// 与 [`UiamApiCatalogOverviewVo`] 同一套计数口径：`total` 不含 `drift` 与 `retired`，
/// `typed` 只数现存接口；统计卡分母另用概况里的全范围无条件总数。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiCatalogStatsVo {
    /// 现存接口总数（不含注解漂移与已退役）
    pub total: u64,
    /// 有完整 schema 的现存接口数
    pub typed: u64,
    /// 已登记
    pub ok: u64,
    /// 未登记
    pub uncovered: u64,
    /// 已失效
    pub stale: u64,
    /// 登记表没拉到、无法判定
    pub unknown: u64,
    /// 注解漂移
    pub drift: u64,
    /// 已退役墓碑
    pub retired: u64,
}

/// # 目录概况
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiCatalogOverviewVo {
    /// 快照生成时间（毫秒）
    pub generated_at: u64,
    /// 快照年龄（毫秒）；前端据此提示"数据可能是旧的"
    pub age_ms: u64,
    /// 登记表本次是否拉到；`null` 表示正常
    pub registry_error: Option<String>,
    /// 服务概况，按服务键排序
    pub services: Vec<UiamApiServiceVo>,
    /// 全部服务接口总数
    pub total: u64,
    /// 有完整 schema 的操作数
    pub typed: u64,
    /// 只有路由的操作数
    pub placeholder: u64,
    /// `typed / total`，0~1
    pub coverage: f64,
    /// 已登记（绿）
    pub ok: u64,
    /// 未登记（红）
    pub uncovered: u64,
    /// 已失效（灰）
    pub stale: u64,
    /// 登记表没拉到、无法判定
    pub unknown: u64,
    /// 注解漂移总数：文档里有、路由表里没有，运行期一定打不到
    pub drift: u64,
    /// 已退役墓碑总数：历史存在、已停用，保留可查，不进接口数也不进告警
    pub retired: u64,
}

/// # 分页结果
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiCatalogPageVo {
    /// 命中总数
    pub total: u64,
    /// 当前页，从 1 开始
    pub page: u32,
    /// 每页条数
    pub page_size: u32,
    /// 当前页数据
    pub rows: Vec<UiamApiRouteVo>,
}

/// # 单个操作的完整契约
///
/// `operation` 是该操作在 OpenAPI 里的原样节点（参数、请求体、响应、`x-robotech`），
/// 前端按标准 OpenAPI 结构渲染即可，不需要再理解一层自定义格式。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiDetailVo {
    /// 服务键
    pub svc: String,
    /// `{方法}:{形状}`
    pub operation_id: String,
    /// 请求方法
    pub method: String,
    /// 路径形状
    pub shape: String,
    /// 原始路径模板
    pub template: String,
    /// 三态
    pub state: String,
    /// 登记表策略
    pub access_policy: Option<String>,
    /// OpenAPI 操作节点原文
    #[schema(value_type = Object)]
    pub operation: serde_json::Value,
    /// 该操作引用到的 schema 闭包：名 → `components.schemas` 定义
    ///
    /// 只带 `operation` 里 `$ref` 递归可达的那几个，不是整套文档。前端拿它把
    /// `{"$ref": "#/components/schemas/X"}` 就地展开成字段表，不必再回源。
    #[schema(value_type = Object)]
    pub schemas: std::collections::BTreeMap<String, serde_json::Value>,
}
