//! # 接口目录
//!
//! 四个只读/刷新入口，数据来自 [`crate::svc::uiam_api_catalog_svc`] 的聚合快照：
//! 各服务的 `/{svc}/openapi.json` + `adm` 的路由登记表。

use crate::svc::{detail, overview, page, refresh};
use axum::extract::Query;
use axum::response::Json;
use robotech::api::Ro;
use robotech::macros::log_call;
use robotech::web::CtrlError;
use uiam_api::dto::{UiamApiCatalogQuery, UiamApiDetailQuery};
use uiam_api::vo::{UiamApiCatalogOverviewVo, UiamApiCatalogPageVo, UiamApiDetailVo};

/// # 目录概况
///
/// 每个服务的接口数、schema 覆盖率，以及三态（已登记 / 未登记 / 已失效）计数。
/// `ageMs` 是快照年龄，超过 60 秒会触发后台重建。
#[utoipa::path(
    get,
    path = "/uiam/api-catalog/overview",
    responses((status = OK, body = Ro<UiamApiCatalogOverviewVo>))
)]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn overview_handler() -> Result<Json<Ro<UiamApiCatalogOverviewVo>>, CtrlError> {
    Ok(Json(
        Ro::success("查询目录概况成功".to_string()).extra(Some(overview().await?)),
    ))
}

/// # 分页查询接口
///
/// 支持按服务、模块、方法、三态、来源筛选，关键词匹配路径 / `operationId` /
/// 摘要 / 标签。结果按 `(服务, 形状, 方法)` 稳定排序。
#[utoipa::path(
    get,
    path = "/uiam/api-catalog/page",
    params(
        ("svc" = Option<String>, Query, description = "服务键，如 adm"),
        ("module" = Option<String>, Query, description = "模块键，如 user"),
        ("method" = Option<String>, Query, description = "请求方法"),
        ("keyword" = Option<String>, Query, description = "路径/操作标识/摘要/标签关键词"),
        ("state" = Option<String>, Query, description = "ok/uncovered/stale/drift/unknown/retired；drift=注解有路由没注册，retired=已退役墓碑（默认列表不含，需显式指定）"),
        ("source" = Option<String>, Query, description = "typed/route/registry"),
        ("page" = Option<u32>, Query, description = "页码，从 1 开始"),
        ("pageSize" = Option<u32>, Query, description = "每页条数，默认 50，最大 200"),
    ),
    responses((status = OK, body = Ro<UiamApiCatalogPageVo>))
)]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn page_handler(
    Query(query): Query<UiamApiCatalogQuery>,
) -> Result<Json<Ro<UiamApiCatalogPageVo>>, CtrlError> {
    Ok(Json(
        Ro::success("查询接口目录成功".to_string()).extra(Some(page(query).await?)),
    ))
}

/// # 单个操作的完整契约
///
/// 返回该操作在 OpenAPI 里的原样节点，前端按标准结构渲染参数与响应；
/// `state` / `accessPolicy` 说明它在权限登记表里的处境。
#[utoipa::path(
    get,
    path = "/uiam/api-catalog/detail",
    params(
        ("svc" = Option<String>, Query, description = "服务键；同名多服务时必填"),
        ("method" = String, Query, description = "请求方法，如 GET"),
        ("shape" = String, Query, description = "路径形状或模板，如 /adm/user/{}"),
    ),
    responses((status = OK, body = Ro<UiamApiDetailVo>))
)]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn detail_handler(
    Query(query): Query<UiamApiDetailQuery>,
) -> Result<Json<Ro<UiamApiDetailVo>>, CtrlError> {
    Ok(Json(
        Ro::success("查询接口详情成功".to_string()).extra(Some(detail(query).await?)),
    ))
}

/// # 强制重建目录快照
///
/// 发版后立刻要看新契约时用。会重新拉取所有已配置服务的文档与登记表，
/// 忽略 60 秒 TTL。
#[utoipa::path(
    post,
    path = "/uiam/api-catalog/refresh",
    responses((status = OK, body = Ro<UiamApiCatalogOverviewVo>))
)]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn refresh_handler() -> Result<Json<Ro<UiamApiCatalogOverviewVo>>, CtrlError> {
    Ok(Json(
        Ro::success("重建目录快照成功".to_string()).extra(Some(refresh().await?)),
    ))
}
