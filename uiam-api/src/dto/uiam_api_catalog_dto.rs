use serde::Deserialize;
use utoipa::ToSchema;

/// # 接口目录查询
///
/// 所有条件之间是 AND；关键词只匹配路径、`operationId`、摘要与标签。
#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiCatalogQuery {
    /// 服务键（配置里的 `[api.<key>]`，也是网关 `svc_code`）
    #[serde(default)]
    pub svc: Option<String>,
    /// 模块键（路径第二段，如 `user`）
    #[serde(default)]
    pub module: Option<String>,
    /// 请求方法，大小写不敏感
    #[serde(default)]
    pub method: Option<String>,
    /// 关键词：路径片段 / `operationId` / 摘要 / 标签
    #[serde(default)]
    pub keyword: Option<String>,
    /// 三态筛选：`ok` / `uncovered` / `stale` / `unknown`
    #[serde(default)]
    pub state: Option<String>,
    /// 事实来源：`typed`（有 `#[utoipa::path]`）/ `route`（只有路由）/ `registry`（只在登记表里）
    #[serde(default)]
    pub source: Option<String>,
    /// 页码，从 1 开始；缺省 1
    #[serde(default)]
    pub page: Option<u32>,
    /// 每页条数；缺省 50，最大 200
    #[serde(default)]
    pub page_size: Option<u32>,
    /// 多字段排序：`字段:asc,字段:desc`，字段为 snake_case 或 camelCase
    #[serde(default, rename = "_orderBy", alias = "_order_by")]
    pub order_by: Option<String>,
}

/// # 单个操作的详情查询
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamApiDetailQuery {
    /// 服务键；缺省按全目录唯一匹配
    #[serde(default)]
    pub svc: Option<String>,
    /// 请求方法，如 `GET`
    pub method: String,
    /// 路径形状或模板，如 `/adm/user/{}`、`/adm/user/{id}`
    pub shape: String,
}
