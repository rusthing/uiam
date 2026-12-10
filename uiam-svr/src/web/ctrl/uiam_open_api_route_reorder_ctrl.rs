//! # 开放 API 路由重排
//!
//! `POST /uiam/open-api-route/reorder`：提交同一监听器下完整 id 顺序。

use crate::svc::reorder_open_api_route;
use axum::debug_handler;
use axum::http::HeaderMap;
use axum::response::Json;
use robotech::api::{Ro, U64};
use robotech::macros::log_call;
use robotech::web::CtrlError;
use robotech::web::ctrl_utils::get_current_user_id;
use serde::Deserialize;

/// 重排请求体：裸数组或 `{ "ids": [...] }`。
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum OpenApiRouteReorderBody {
    /// 裸 id 数组
    Ids(Vec<U64>),
    /// `{ "ids": [...] }`
    Wrapped { ids: Vec<U64> },
}

impl OpenApiRouteReorderBody {
    fn into_ids(self) -> Vec<u64> {
        match self {
            Self::Ids(ids) | Self::Wrapped { ids } => {
                ids.into_iter().map(|id| id.value()).collect()
            }
        }
    }
}

/// # 重排同一监听器下的开放 API 路由
///
/// 提交的 id 必须恰好覆盖同一监听器的全部开放 API 路由，服务端按提交顺序
/// 写回 `sort_order = 1..n`。
#[utoipa::path(
    post,
    path = "/uiam/open-api-route/reorder",
    request_body = Vec<U64>,
    params(("X-User-Id" = String, Header, description = "当前用户 ID")),
    responses((status = OK, body = Ro<u64>))
)]
#[debug_handler]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn reorder_open_api_route_handler(
    headers: HeaderMap,
    Json(body): Json<OpenApiRouteReorderBody>,
) -> Result<Json<Ro<u64>>, CtrlError> {
    let operator_id = get_current_user_id(&headers)?.0;
    let affected = reorder_open_api_route(body.into_ids(), operator_id).await?;
    Ok(Json(
        Ro::success("重排成功".to_string()).extra(Some(affected)),
    ))
}
