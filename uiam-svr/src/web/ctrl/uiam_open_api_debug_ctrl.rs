//! # 开放 API 联调
//!
//! `POST /uiam/open-api-debug/run`：后端代签代发，回显请求与响应。

use crate::svc::debug_open_api;
use axum::debug_handler;
use axum::http::HeaderMap;
use axum::response::Json;
use robotech::api::Ro;
use robotech::macros::log_call;
use robotech::web::CtrlError;
use robotech::web::ctrl_utils::get_current_user_id;
use uiam_api::dto::UiamOpenApiDebugDto;
use uiam_api::vo::UiamOpenApiDebugVo;

/// # 代签并发送一次开放 API 请求
///
/// ## 请求头
/// * `X-User-Id` - 操作者 ID，必需
///
/// ## 说明
/// 私钥只在服务端使用，不会出现在返回里。返回中的 `requestApiTo` 可直接
/// 与真实调用方抓包比对。
#[utoipa::path(
    post,
    path = "/uiam/open-api-debug/run",
    request_body = UiamOpenApiDebugDto,
    params(("X-User-Id" = String, Header, description = "当前用户 ID")),
    responses((status = OK, body = Ro<UiamOpenApiDebugVo>))
)]
#[debug_handler]
#[log_call]
#[allow(clippy::result_large_err)]
pub async fn debug_open_api_handler(
    headers: HeaderMap,
    Json(dto): Json<UiamOpenApiDebugDto>,
) -> Result<Json<Ro<UiamOpenApiDebugVo>>, CtrlError> {
    let _ = get_current_user_id(&headers)?;
    let result = debug_open_api(dto).await?;
    Ok(Json(
        Ro::success("联调完成".to_string()).extra(Some(result)),
    ))
}
