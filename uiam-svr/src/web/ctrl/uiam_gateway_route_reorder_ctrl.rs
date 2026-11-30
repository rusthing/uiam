//! # 网关路由重排控制器
//!
//! 单条动作：`POST /uiam/gateway-route/reorder`。
//!
//! 与 CRUD 的 `#[router(crud)]` 分开：crud 展开的是标准增删改查路由树，
//! 这里是「一次提交同组完整 id 顺序」的动作，路径语义不同，各自一棵树。
//!
//! ## 必须带 `X-User-Id`
//!
//! 重排要写 `updater_id`——与路由的其它写操作一致，审计落在这个 id 上。

use crate::svc::reorder_gateway_route;
use axum::debug_handler;
use axum::http::HeaderMap;
use axum::response::Json;
use robotech::api::{Ro, U64};
use robotech::macros::log_call;
use robotech::web::ctrl_utils::get_current_user_id;
use robotech::web::CtrlError;
use serde::Deserialize;

/// # 重排请求体
///
/// 同时接受裸数组 `["id1","id2"]` 与 `{ "ids": [...] }` 两种写法，
/// 前端用后者（可读），Swagger 与手工 curl 用前者（省事）。
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum RouteReorderBody {
    /// 裸 id 数组
    Ids(Vec<U64>),
    /// `{ "ids": [...] }`
    Wrapped { ids: Vec<U64> },
}

impl RouteReorderBody {
    fn into_ids(self) -> Vec<u64> {
        match self {
            Self::Ids(ids) | Self::Wrapped { ids } => {
                ids.into_iter().map(|id| id.value()).collect()
            }
        }
    }
}

/// # 重排同一监听器下的路由
///
/// 提交的 id 必须恰好覆盖同一监听器的全部路由（不多不少），
/// 服务端按提交顺序写回 `sort_no = 1..n`。
///
/// ## 请求头
/// * `X-User-Id` - 操作者 ID，记进 `updater_id`，必需
///
/// ## 返回值
/// * `Ro<u64>` - 实际更新的行数
#[utoipa::path(
    post,
    path = "/uiam/gateway-route/reorder",
    request_body = Vec<U64>,
    params(("X-User-Id" = String, Header, description = "当前用户 ID")),
    responses((status = OK, body = Ro<u64>))
)]
#[debug_handler]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn reorder_route_handler(
    headers: HeaderMap,
    Json(body): Json<RouteReorderBody>,
) -> Result<Json<Ro<u64>>, CtrlError> {
    let operator_id = get_current_user_id(&headers)?.0;
    let affected = reorder_gateway_route(body.into_ids(), operator_id).await?;
    Ok(Json(
        Ro::success("重排成功".to_string()).extra(Some(affected)),
    ))
}
