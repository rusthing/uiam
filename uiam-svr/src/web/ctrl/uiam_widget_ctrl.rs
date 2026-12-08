//! # 桌面组件目录控制器
//!
//! | 方法 | 路径 | 作用 |
//! |---|---|---|
//! | `GET` | `/uiam/widgets` | 当前用户可见的 widget 定义 |
//! | `POST` | `/uiam/widgets/register` | 应用按来源注册 widget |
//! | `GET` | `/uiam/widgets/layout` | 生效布局（用户 > 角色 > 默认） |
//! | `PUT` | `/uiam/widgets/layout` | 维护默认/角色布局 |
//!
//! `X-User-Id` 决定数据归属；Cookie 只透传给 adm 取角色，不在 uiam 落盘。

use crate::adm_client;
use crate::svc::{effective_layout, list_widgets, managed_layout, register_widget, save_layout};
use axum::debug_handler;
use axum::extract::Query;
use axum::http::HeaderMap;
use axum::response::Json;
use robotech::api::Ro;
use robotech::macros::log_call;
use robotech::web::ctrl_utils::get_current_user_id;
use robotech::web::CtrlError;
use serde::Deserialize;
use uiam_api::dto::{UiamWidgetLayoutSaveDto, UiamWidgetRegisterDto};
use uiam_api::vo::{UiamWidgetLayoutVo, UiamWidgetVo};

/// # 当前用户可见的 widget 定义
#[utoipa::path(
    get,
    path = "/uiam/widgets",
    params(("X-User-Id" = String, Header, description = "用户 ID")),
    responses((status = OK, body = Ro<Vec<UiamWidgetVo>>))
)]
#[debug_handler]
#[log_call]
pub async fn list_widgets_handler(
    headers: HeaderMap,
) -> Result<Json<Ro<Vec<UiamWidgetVo>>>, CtrlError> {
    // 仍要求 X-User-Id：与 uiam 其它接口一致，缺身份的请求直接拒绝
    let _user_id = get_current_user_id(&headers)?.0;
    let context = adm_client::load_user_context(adm_client::cookie_of(&headers)).await;
    let perm_urns = context
        .map(|ctx| ctx.perm_urns)
        .unwrap_or_default();
    let data = list_widgets(&perm_urns).await?;
    Ok(Json(Ro::success("获取组件定义成功".to_string()).extra(Some(data))))
}

/// # 应用注册 widget 定义
#[utoipa::path(
    post,
    path = "/uiam/widgets/register",
    params(("X-User-Id" = String, Header, description = "用户 ID")),
    request_body = UiamWidgetRegisterDto,
    responses((status = OK, body = Ro<UiamWidgetVo>))
)]
#[debug_handler]
#[log_call]
pub async fn register_widget_handler(
    headers: HeaderMap,
    Json(dto): Json<UiamWidgetRegisterDto>,
) -> Result<Json<Ro<UiamWidgetVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    let data = register_widget(dto, user_id).await?;
    Ok(Json(Ro::success("注册组件成功".to_string()).extra(Some(data))))
}

/// # 生效桌面布局
#[utoipa::path(
    get,
    path = "/uiam/widgets/layout",
    params(("X-User-Id" = String, Header, description = "用户 ID")),
    responses((status = OK, body = Ro<UiamWidgetLayoutVo>))
)]
#[debug_handler]
#[log_call]
pub async fn get_layout_handler(
    headers: HeaderMap,
) -> Result<Json<Ro<UiamWidgetLayoutVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    let data = effective_layout(user_id, adm_client::cookie_of(&headers)).await?;
    Ok(Json(Ro::success("获取桌面布局成功".to_string()).extra(Some(data))))
}

/// # 指定角色的原始布局（管理界面编辑用）
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedLayoutQuery {
    /// `0` = 默认布局；非 0 = adm 角色 ID
    pub role_id: u64,
}

/// # 指定角色的原始布局
#[utoipa::path(
    get,
    path = "/uiam/widgets/layout/manage",
    params(
        ("X-User-Id" = String, Header, description = "用户 ID"),
        ("roleId" = u64, Query, description = "0=默认布局，非0=adm 角色 ID"),
    ),
    responses((status = OK, body = Ro<Option<UiamWidgetLayoutVo>>))
)]
#[debug_handler]
#[log_call]
pub async fn get_managed_layout_handler(
    headers: HeaderMap,
    Query(query): Query<ManagedLayoutQuery>,
) -> Result<Json<Ro<Option<UiamWidgetLayoutVo>>>, CtrlError> {
    let _user_id = get_current_user_id(&headers)?.0;
    let data = managed_layout(query.role_id).await?;
    Ok(Json(Ro::success("获取布局成功".to_string()).extra(Some(data))))
}

/// # 保存默认/角色布局
#[utoipa::path(
    put,
    path = "/uiam/widgets/layout",
    params(("X-User-Id" = String, Header, description = "用户 ID")),
    request_body = UiamWidgetLayoutSaveDto,
    responses((status = OK, body = Ro<UiamWidgetLayoutVo>))
)]
#[debug_handler]
#[log_call]
pub async fn save_layout_handler(
    headers: HeaderMap,
    Json(dto): Json<UiamWidgetLayoutSaveDto>,
) -> Result<Json<Ro<UiamWidgetLayoutVo>>, CtrlError> {
    let user_id = get_current_user_id(&headers)?.0;
    let data = save_layout(dto, user_id).await?;
    Ok(Json(Ro::success("保存桌面布局成功".to_string()).extra(Some(data))))
}
