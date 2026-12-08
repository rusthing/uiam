//! # 全局站点配置
//!
//! 站点标题与图标不属于某个用户，不能继续放在 `uiam_user_pref`：登录页、
//! 其它浏览器和其它标签页都必须看到同一份品牌配置。这里使用 `uiam_option`
//! 的 `site_title` / `site_icon` 两行保存；缺失或空值返回 `null`，由调用方
//! 继续应用部署环境变量与内置默认值。
//!
//! 读取直接查库而不是做进程内缓存：配置只有两行、页面加载时才请求一次，
//! 而且多实例部署下不需要额外的缓存失效广播。

use crate::dao::UiamOptionDao;
use crate::mo::uiam_option::{ActiveModel, Column, Entity};
use robotech::dao::DaoError;
use robotech::db::get_db_conn;
use robotech::svc::SvcError;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter, Set, TransactionTrait,
};
use std::borrow::Cow;
use uiam_api::dto::UiamSiteConfigSaveDto;
use uiam_api::vo::UiamSiteConfigVo;

pub const OPTION_SITE_TITLE: &str = "site_title";
pub const OPTION_SITE_ICON: &str = "site_icon";

const OPTION_NAME_TITLE: &str = "站点标题";
const OPTION_NAME_ICON: &str = "站点图标";
const MAX_NAME_CHARS: usize = 40;
const MAX_ICON_CHARS: usize = 1024;

/// 前端内置图标 id；与 `uiam-web/src/lib/site.ts` 保持一致。
const PRESET_ICONS: &[&str] = &["gateway", "grid", "pulse", "layers"];
/// 允许通过本站图标代理读取的 OSS 图片扩展名。
const PROXIED_IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg"];

/// OSS 预览路径的固定前缀；只接受对象 ID + 图片扩展名，不接受任意 URL。
const OSS_PREVIEW_PREFIX: &str = "/oss/file/preview/";

/// # 读取已配置的站点项（未配置的字段为 `null`）
pub async fn get_site_config() -> Result<UiamSiteConfigVo, SvcError> {
    let db = get_db_conn()?;
    let rows = Entity::find()
        .filter(Column::Code.is_in([OPTION_SITE_TITLE, OPTION_SITE_ICON]))
        .all(db.as_ref())
        .await
        .map_err(db_err)?;

    let title = rows
        .iter()
        .find(|row| row.code == OPTION_SITE_TITLE)
        .map(|row| row.value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let icon = rows
        .iter()
        .find(|row| row.code == OPTION_SITE_ICON)
        .map(|row| row.value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    Ok(UiamSiteConfigVo { name: title, icon })
}

/// # 保存完整站点配置
///
/// 空白值删除对应行，达到“恢复默认”的效果。保存后返回重新读取的生效值。
pub async fn save_site_config(
    dto: UiamSiteConfigSaveDto,
    operator_id: u64,
) -> Result<UiamSiteConfigVo, SvcError> {
    let name = dto.name.trim();
    let icon = dto.icon.trim();
    validate_name(name)?;
    validate_icon(icon)?;

    let operator = to_i64(operator_id)?;
    let now = wheel_rs::time_utils::now_ms() as i64;
    let db = get_db_conn()?;
    let tx = db.begin().await.map_err(db_err)?;

    upsert_or_delete(
        &tx,
        OPTION_SITE_TITLE,
        OPTION_NAME_TITLE,
        name,
        operator,
        now,
    )
    .await?;
    upsert_or_delete(&tx, OPTION_SITE_ICON, OPTION_NAME_ICON, icon, operator, now).await?;

    tx.commit().await.map_err(db_err)?;
    get_site_config().await
}

async fn upsert_or_delete<C>(
    db: &C,
    code: &str,
    display_name: &str,
    value: &str,
    operator: i64,
    now: i64,
) -> Result<(), SvcError>
where
    C: ConnectionTrait + Sync,
{
    let existing = Entity::find()
        .filter(Column::Code.eq(code))
        .one(db)
        .await
        .map_err(db_err)?;

    if value.is_empty() {
        if let Some(row) = existing {
            Entity::delete_by_id(row.id)
                .exec(db)
                .await
                .map_err(db_err)?;
        }
        return Ok(());
    }

    match existing {
        Some(row) => {
            let mut active: ActiveModel = row.into();
            active.value = Set(value.to_string());
            active.updater_id = Set(operator);
            active.update_ms = Set(now);
            active.update(db).await.map_err(db_err)?;
        }
        None => {
            UiamOptionDao::insert(
                ActiveModel {
                    code: Set(code.to_string()),
                    name: Set(display_name.to_string()),
                    value: Set(value.to_string()),
                    remark: Set(Some("全局站点身份配置".to_string())),
                    creater_id: Set(operator),
                    create_ms: Set(now),
                    updater_id: Set(operator),
                    update_ms: Set(now),
                    ..Default::default()
                },
                db,
            )
            .await
            .map_err(SvcError::from)?;
        }
    }
    Ok(())
}

/// # 把当前配置中的 OSS 地址转换为内部预览路径
///
/// 返回 `None` 表示当前图标不是本站 OSS 对象，调用方不应提供代理。
pub fn oss_preview_path(icon: &str) -> Option<String> {
    let icon = icon
        .strip_prefix("/oss-rs-svr")
        .or_else(|| icon.strip_prefix("/oss-svr"))
        .unwrap_or(icon);
    let object = icon.strip_prefix(OSS_PREVIEW_PREFIX)?;
    let (id, ext) = object.split_once('.')?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let ext = ext.to_ascii_lowercase();
    if !PROXIED_IMAGE_EXTS.contains(&ext.as_str()) {
        return None;
    }
    Some(format!("{OSS_PREVIEW_PREFIX}{id}.{ext}"))
}

/// 图标响应的 Content-Type；调用方已通过 [`oss_preview_path`] 校验扩展名。
pub fn image_content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or_default() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn validate_name(name: &str) -> Result<(), SvcError> {
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(invalid(format!("站点标题不能超过 {MAX_NAME_CHARS} 个字符")));
    }
    if name.chars().any(|ch| ch.is_control()) {
        return Err(invalid("站点标题不能包含控制字符"));
    }
    Ok(())
}

fn validate_icon(icon: &str) -> Result<(), SvcError> {
    if icon.chars().count() > MAX_ICON_CHARS {
        return Err(invalid(format!(
            "站点图标地址不能超过 {MAX_ICON_CHARS} 个字符"
        )));
    }
    if icon.is_empty() || PRESET_ICONS.contains(&icon) {
        return Ok(());
    }
    if icon.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err(invalid("站点图标地址不能包含空白或控制字符"));
    }
    if icon.starts_with("/oss/file/")
        || icon.starts_with("/oss-rs-svr/oss/file/")
        || icon.starts_with("/oss-svr/oss/file/")
    {
        let normalized = icon
            .strip_prefix("/oss-rs-svr")
            .or_else(|| icon.strip_prefix("/oss-svr"))
            .unwrap_or(icon)
            .to_string();
        if oss_preview_path(&normalized).is_none() {
            return Err(invalid("OSS 图标必须是数字对象 ID 加受支持的图片扩展名"));
        }
        return Ok(());
    }
    if icon.starts_with("data:image/") {
        // 兼容早期已经保存的 data URL；限制总长度，避免把大图片塞进配置表。
        return Ok(());
    }
    if let Ok(url) = reqwest::Url::parse(icon) {
        if matches!(url.scheme(), "http" | "https") {
            return Ok(());
        }
        return Err(invalid("站点图标只支持 http(s) 地址、站内路径或内置图标"));
    }
    if !icon.starts_with("//") && (icon.starts_with('/') || !icon.contains(':')) {
        return Ok(());
    }
    Err(invalid("站点图标地址格式不正确"))
}

fn to_i64(id: u64) -> Result<i64, SvcError> {
    i64::try_from(id).map_err(|_| invalid("操作人 ID 超出范围"))
}

fn invalid(message: impl Into<String>) -> SvcError {
    SvcError::Validation(
        validator::ValidationError::new("uiam_site_invalid")
            .with_message(Cow::Owned(message.into())),
    )
}

fn db_err(err: sea_orm::DbErr) -> SvcError {
    SvcError::from(DaoError::parse_db_err(err))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_presets_and_oss_preview_urls() {
        for preset in PRESET_ICONS {
            assert!(validate_icon(preset).is_ok());
        }
        assert!(validate_icon("/oss-rs-svr/oss/file/preview/123.png").is_ok());
        assert!(validate_icon("/oss/file/preview/123.JPG").is_ok());
        assert!(validate_icon("https://example.com/icon.svg").is_ok());
        assert!(validate_icon("/uiam-web/icon.png").is_ok());
    }

    #[test]
    fn rejects_general_proxy_paths_and_bad_schemes() {
        assert!(validate_icon("javascript:alert(1)").is_err());
        assert!(validate_icon("//example.com/icon.png").is_err());
        assert!(validate_icon("/oss/file/preview/123.exe").is_err());
        assert!(validate_icon("/oss/file/download/123.png").is_err());
        assert!(validate_icon("https://example.com/a b.png").is_err());
    }

    #[test]
    fn oss_proxy_only_accepts_numeric_image_objects() {
        assert_eq!(
            oss_preview_path("/oss/file/preview/123.PNG").as_deref(),
            Some("/oss/file/preview/123.png")
        );
        assert!(oss_preview_path("/oss/file/preview/../123.png").is_none());
        assert!(oss_preview_path("/oss/file/preview/123.exe").is_none());
        assert!(oss_preview_path("https://example.com/123.png").is_none());
    }

    #[test]
    fn title_limit_counts_characters_not_bytes() {
        assert!(validate_name("统一身份认证平台").is_ok());
        assert!(validate_name(&"平".repeat(41)).is_err());
        assert!(validate_name(&"平".repeat(40)).is_ok());
        assert!(validate_name("a\nb").is_err());
    }
}
