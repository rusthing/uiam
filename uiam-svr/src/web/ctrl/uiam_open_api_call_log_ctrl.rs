//! # 开放 API 调用日志查询
//!
//! `GET /uiam/open-api-call-log/page`。

use crate::svc::page_call_log;
use axum::extract::Query;
use axum::response::Json;
use robotech::api::Ro;
use robotech::macros::log_call;
use robotech::web::CtrlError;
use uiam_api::dto::UiamOpenApiCallLogQuery;
use uiam_api::vo::UiamOpenApiCallLogPageVo;

/// # 分页查询调用日志
///
/// ## 参数
/// - `gatewayCode`：必填，网关配置标识（`consulKey` 去掉 `.toml`）
/// - `authCode` / `method` / `success` / `fromMs` / `toMs`：可选筛选
/// - `page` / `pageSize`：分页，缺省 1 / 50（最大 200）
#[utoipa::path(
    get,
    path = "/uiam/open-api-call-log/page",
    params(
        ("gatewayCode" = String, Query, description = "网关配置标识"),
        ("authCode" = Option<String>, Query, description = "授权编码"),
        ("method" = Option<String>, Query, description = "请求方法"),
        ("success" = Option<bool>, Query, description = "只看成功/失败"),
        ("fromMs" = Option<u64>, Query, description = "起始时间（毫秒）"),
        ("toMs" = Option<u64>, Query, description = "结束时间（毫秒）"),
        ("page" = Option<u32>, Query, description = "页码"),
        ("pageSize" = Option<u32>, Query, description = "每页条数"),
    ),
    responses((status = OK, body = Ro<UiamOpenApiCallLogPageVo>))
)]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn page_call_log_handler(
    Query(query): Query<UiamOpenApiCallLogQuery>,
) -> Result<Json<Ro<UiamOpenApiCallLogPageVo>>, CtrlError> {
    let page = page_call_log(query).await?;
    Ok(Json(Ro::success("查询成功".to_string()).extra(Some(page))))
}
