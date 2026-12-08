//! # 全局站点配置控制器
//!
//! | 方法 | 路径 | 作用 |
//! |---|---|---|
//! | `GET` | `/uiam/site/public` | 公开读取已配置的标题与图标 |
//! | `PUT` | `/uiam/site` | 保存全局站点配置（需要操作人） |
//! | `GET` | `/uiam/site/icon` | 公开读取当前 OSS 图标，供登录页与 favicon 使用 |

use crate::oss_client;
use crate::svc::{get_site_config, image_content_type, oss_preview_path, save_site_config};
use axum::Json;
use axum::debug_handler;
use axum::http::StatusCode;
use axum::http::{HeaderMap, header};
use axum::response::{IntoResponse, Response};
use robotech::api::Ro;
use robotech::macros::log_call;
use robotech::svc::SvcError;
use robotech::web::CtrlError;
use robotech::web::ctrl_utils::get_current_user_id;
use uiam_api::dto::UiamSiteConfigSaveDto;
use uiam_api::vo::UiamSiteConfigVo;

/// # 公开读取站点配置
///
/// 登录页在建立会话前就要显示平台名称和图标，因此这里不要求
/// `X-User-Id`，只返回标题和图标两个字段。
#[utoipa::path(
    get,
    path = "/uiam/site/public",
    responses((status = OK, body = Ro<UiamSiteConfigVo>))
)]
#[debug_handler]
#[log_call]
pub async fn get_site_handler() -> Result<Json<Ro<UiamSiteConfigVo>>, CtrlError> {
    let data = get_site_config().await?;
    Ok(Json(
        Ro::success("获取站点配置成功".to_string()).extra(Some(data)),
    ))
}

/// # 保存站点配置
///
/// 空白标题 / 图标表示删除对应数据库选项并恢复默认值。
#[utoipa::path(
    put,
    path = "/uiam/site",
    params(("X-User-Id" = String, Header, description = "操作人 ID")),
    request_body = UiamSiteConfigSaveDto,
    responses((status = OK, body = Ro<UiamSiteConfigVo>))
)]
#[debug_handler]
#[log_call]
pub async fn save_site_handler(
    headers: HeaderMap,
    Json(dto): Json<UiamSiteConfigSaveDto>,
) -> Result<Json<Ro<UiamSiteConfigVo>>, CtrlError> {
    let operator_id = get_current_user_id(&headers)?.0;
    let data = save_site_config(dto, operator_id).await?;
    Ok(Json(
        Ro::success("保存站点配置成功".to_string()).extra(Some(data)),
    ))
}

/// # 公开读取当前 OSS 图标
///
/// 只代理当前站点配置指向的图片对象，不接受调用方传入任意对象 ID。
/// 外部 URL、内置图标和非 OSS 路径不经过这里，直接由浏览器加载。
#[utoipa::path(
    get,
    path = "/uiam/site/icon",
    responses((status = OK, description = "站点图标图片", body = Vec<u8>))
)]
#[debug_handler]
#[log_call]
pub async fn get_site_icon_handler() -> Result<Response, CtrlError> {
    let site = get_site_config().await?;
    let icon = site.icon.as_deref().unwrap_or("");
    let preview_path = oss_preview_path(icon)
        .ok_or_else(|| SvcError::NotFound("当前站点图标不是可代理的 OSS 图片".to_string()))?;
    let content_type = image_content_type(&preview_path);

    let bytes = oss_client::preview(&preview_path)
        .await
        .map_err(|err| SvcError::Runtime(anyhow::anyhow!("读取站点图标失败：{err}")))?;

    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, content_type.parse()?);
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse()?);
    // 配置切换后尽快让 favicon / 登录页更新；对象内容本身不可变，
    // 这里不使用长缓存，避免换图后长时间显示旧图标。
    headers.insert(header::CACHE_CONTROL, "no-cache".parse()?);
    if content_type == "image/svg+xml" {
        // SVG 可携带脚本；与 OSS 预览一致，直接打开时也放进沙箱。
        headers.insert(header::CONTENT_SECURITY_POLICY, "sandbox".parse()?);
    }

    Ok((StatusCode::OK, headers, bytes).into_response())
}
