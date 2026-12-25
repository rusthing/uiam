//! # 接口目录
//!
//! 五个只读/刷新入口，数据来自 [`crate::svc::uiam_api_catalog_svc`] 的聚合快照：
//! 各服务的 `/{svc}/openapi.json` + `adm` 的路由登记表。

use std::collections::HashMap;

use crate::svc::{detail, overview, page_raw, refresh, stats};
use axum::extract::Query;
use axum::response::Json;
use robotech::api::Ro;
use robotech::macros::log_call;
use robotech::web::CtrlError;
use uiam_api::dto::UiamApiDetailQuery;
use uiam_api::vo::{
    UiamApiCatalogOverviewVo, UiamApiCatalogPageVo, UiamApiCatalogStatsVo, UiamApiDetailVo,
};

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
/// 摘要 / 标签；列筛选走 `字段-op` / `字段-0`，多字段排序走 `_orderBy=字段:asc,字段:desc`。
/// 未给 state 条件时默认隐藏 `retired` 墓碑。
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
        ("_orderBy" = Option<String>, Query, description = "多字段排序，如 template:asc,method:desc"),
        ("template-op" = Option<String>, Query, description = "列筛选运算符：ct/sw/ew/il/ni/ey/ny 等"),
        ("template-0" = Option<String>, Query, description = "列筛选第 1 个参数值"),
        ("template-1" = Option<String>, Query, description = "列筛选第 2 个参数值"),
    ),
    responses((status = OK, body = Ro<UiamApiCatalogPageVo>))
)]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn page_handler(
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Ro<UiamApiCatalogPageVo>>, CtrlError> {
    Ok(Json(
        Ro::success("查询接口目录成功".to_string()).extra(Some(page_raw(&query).await?)),
    ))
}

/// # 目录统计（叠加当前筛选）
///
/// 与分页接口使用同一套筛选条件（忽略 state 条件与默认隐藏 `retired` 的规则），
/// 返回各状态桶计数，供顶部统计卡展示分子；分母使用概况接口的全范围无条件总数。
#[utoipa::path(
    get,
    path = "/uiam/api-catalog/stats",
    params(
        ("svc" = Option<String>, Query, description = "服务键，如 adm"),
        ("module" = Option<String>, Query, description = "模块键，如 user"),
        ("method" = Option<String>, Query, description = "请求方法"),
        ("keyword" = Option<String>, Query, description = "路径/操作标识/摘要/标签关键词"),
        ("source" = Option<String>, Query, description = "typed/route/registry"),
    ),
    responses((status = OK, body = Ro<UiamApiCatalogStatsVo>))
)]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn stats_handler(
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Ro<UiamApiCatalogStatsVo>>, CtrlError> {
    Ok(Json(
        Ro::success("统计接口目录成功".to_string()).extra(Some(stats(&query).await?)),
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
