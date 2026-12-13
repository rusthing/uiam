//! # 桌面组件目录与布局服务
//!
//! 定义来自 `uiam_widget`（按来源隔离，应用可注册），布局来自
//! `uiam_widget_layout`（默认 + 角色）。用户自己摆过的桌面存在偏好里，
//! 优先级最高；这里是「用户 > 角色 > 默认」的唯一判定点。
//!
//! 角色由 adm 提供：只透传 Cookie 调 `/adm/auth/me`，adm 不可达时回落默认布局。

use crate::adm_client::{self, AdmUserContext};
use crate::dao::{UiamWidgetDao, UiamWidgetLayoutDao};
use crate::mo::uiam_widget::{ActiveModel as WidgetActive, Column as WidgetColumn, Entity as WidgetEntity};
use crate::mo::uiam_widget_layout::{
    ActiveModel as LayoutActive, Column as LayoutColumn, Entity as LayoutEntity,
};
use robotech::dao::DaoError;
use robotech::db::get_db_conn;
use robotech::svc::SvcError;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter, QueryOrder, Set,
};
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashSet;
use tracing::warn;
use uiam_api::dto::{UiamWidgetLayoutSaveDto, UiamWidgetRegisterDto};
use uiam_api::vo::{UiamLayoutItemVo, UiamWidgetLayoutVo, UiamWidgetVo};

const USER_DESKTOP_KEY: &str = "uiam-desktop";
const SOURCE_UIAM: &str = "uiam";
const MAX_ITEMS: usize = 64;
const VALID_SIZES: &[&str] = &["small", "medium", "large", "xl"];
const VALID_RENDER_TYPES: &[&str] = &["builtin", "iframe", "data", "placeholder"];

/// # 当前用户可见的 widget 定义
///
/// 停用的不下发；有 `perm_urn` 的按 adm 下发的权限 URN 过滤。adm 没连上时
/// 权限集合为空，带权限要求的卡片宁可不显示，也不越权下发。
pub async fn list_widgets(perm_urns: &[String]) -> Result<Vec<UiamWidgetVo>, SvcError> {
    let db = get_db_conn()?;
    list_widgets_with_db(db.as_ref(), perm_urns).await
}

/// # 当前用户可见的 widget 定义（指定连接）
pub async fn list_widgets_with_db<C>(
    db: &C,
    perm_urns: &[String],
) -> Result<Vec<UiamWidgetVo>, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let allowed: HashSet<&str> = perm_urns.iter().map(String::as_str).collect();
    let rows = WidgetEntity::find()
        .filter(WidgetColumn::Enabled.eq(true))
        .order_by_asc(WidgetColumn::SortOrder)
        .order_by_asc(WidgetColumn::Id)
        .all(db)
        .await
        .map_err(db_err)?;
    Ok(rows
        .into_iter()
        .filter(|row| {
            row.perm_urn
                .as_deref()
                .map_or(true, |urn| allowed.contains(urn))
        })
        .map(UiamWidgetVo::from_model)
        .collect())
}

/// # 应用注册 widget 定义
///
/// 按 `(source, widget_code)` upsert。`uiam` 是内置保留来源，只能由迁移脚本灌入，
/// 接口拒绝覆盖，避免一次误调用把 12 个内置组件改丢。
pub async fn register_widget(
    dto: UiamWidgetRegisterDto,
    operator_id: u64,
) -> Result<UiamWidgetVo, SvcError> {
    validate_widget(&dto)?;
    let db = get_db_conn()?;
    let operator = to_i64(operator_id)?;
    let now = wheel_rs::time_utils::now_ms() as i64;

    let existing = WidgetEntity::find()
        .filter(WidgetColumn::Source.eq(dto.source.clone()))
        .filter(WidgetColumn::WidgetCode.eq(dto.code.clone()))
        .one(db.as_ref())
        .await
        .map_err(db_err)?;

    let sizes = if dto.sizes.is_empty() {
        dto.default_size.clone()
    } else {
        dto.sizes.join(",")
    };
    let row = match existing {
        Some(row) => {
            let mut active: WidgetActive = row.into();
            active.app_code = Set(dto.app_code.clone());
            active.name = Set(dto.name.clone());
            active.description = Set(dto.description.clone());
            active.category = Set(dto.category.clone());
            active.render_type = Set(dto.render_type.clone());
            active.render_target = Set(dto.render_target.clone());
            active.default_size = Set(dto.default_size.clone());
            active.sizes = Set(sizes);
            active.perm_urn = Set(dto.perm_urn.clone());
            active.sort_order = Set(dto.sort_order);
            active.enabled = Set(dto.enabled);
            active.updater_id = Set(operator);
            active.update_ms = Set(now);
            active.update(db.as_ref()).await.map_err(db_err)?
        }
        None => {
            UiamWidgetDao::insert(
                WidgetActive {
                    source: Set(dto.source.clone()),
                    app_code: Set(dto.app_code.clone()),
                    widget_code: Set(dto.code.clone()),
                    name: Set(dto.name.clone()),
                    description: Set(dto.description.clone()),
                    category: Set(dto.category.clone()),
                    render_type: Set(dto.render_type.clone()),
                    render_target: Set(dto.render_target.clone()),
                    default_size: Set(dto.default_size.clone()),
                    sizes: Set(sizes),
                    perm_urn: Set(dto.perm_urn.clone()),
                    sort_order: Set(dto.sort_order),
                    enabled: Set(dto.enabled),
                    remark: Set(None),
                    creater_id: Set(operator),
                    create_ms: Set(now),
                    updater_id: Set(operator),
                    update_ms: Set(now),
                    ..Default::default()
                },
                db.as_ref(),
            )
            .await
            .map_err(SvcError::from)?
        }
    };
    Ok(UiamWidgetVo::from_model(row))
}

/// # 生效布局
///
/// `cookie` 来自浏览器请求，只用于向 adm 取角色（用户身份仍以 `user_id` 为准）。
pub async fn effective_layout(user_id: u64, cookie: Option<&str>) -> Result<UiamWidgetLayoutVo, SvcError> {
    // 1. 用户自己配置过桌面：最高优先级，adm 都不用查
    let prefs = crate::svc::load_prefs(user_id).await?;
    if let Some(value) = prefs.prefs.get(USER_DESKTOP_KEY) {
        if let Some(items) = parse_user_items(value) {
            if !items.is_empty() {
                let version = value.get("version").and_then(Value::as_u64).unwrap_or(1) as i32;
                return Ok(UiamWidgetLayoutVo {
                    source: "user".to_string(),
                    role_id: "0".to_string(),
                    role_name: None,
                    name: "我的桌面".to_string(),
                    version,
                    items,
                });
            }
        } else {
            warn!(user_id, "uiam-desktop 偏好不是合法布局，按角色布局回落");
        }
    }

    // 2/3. 角色布局 → 默认布局
    let context = adm_client::load_user_context(cookie, Some(user_id)).await;
    effective_layout_with_context(user_id, context.as_ref()).await
}

/// # 按 adm 上下文选布局
///
/// 多角色按 adm 返回顺序（角色 sort_order 升序）取第一份启用的布局。
async fn effective_layout_with_context(
    user_id: u64,
    context: Option<&AdmUserContext>,
) -> Result<UiamWidgetLayoutVo, SvcError> {
    let db = get_db_conn()?;
    let role_ids: Vec<i64> = context
        .map(|ctx| {
            ctx.roles
                .iter()
                .filter_map(|role| role.id.parse::<i64>().ok())
                .collect()
        })
        .unwrap_or_default();

    let mut rows = if role_ids.is_empty() {
        Vec::new()
    } else {
        LayoutEntity::find()
            .filter(LayoutColumn::RoleId.is_in(role_ids.clone()))
            .filter(LayoutColumn::Enabled.eq(true))
            .all(db.as_ref())
            .await
            .map_err(db_err)?
    };
    // adm 顺序就是优先级；数据库查询顺序不能当业务优先级用
    rows.sort_by_key(|row| {
        role_ids
            .iter()
            .position(|id| *id == row.role_id)
            .unwrap_or(usize::MAX)
    });
    let default_row = LayoutEntity::find()
        .filter(LayoutColumn::RoleId.eq(0i64))
        .filter(LayoutColumn::Enabled.eq(true))
        .one(db.as_ref())
        .await
        .map_err(db_err)?;
    let chosen = rows.into_iter().next().or(default_row);

    let Some(row) = chosen else {
        // 迁移脚本没跑或者默认布局被停用：返回空布局，前端至少还有内置组件兜底
        warn!(user_id, "没有可用的桌面布局（默认与角色布局均为空）");
        return Ok(UiamWidgetLayoutVo {
            source: "default".to_string(),
            role_id: "0".to_string(),
            role_name: None,
            name: "空布局".to_string(),
            version: 1,
            items: Vec::new(),
        });
    };

    let items = parse_stored_items(&row.items);
    let source = if row.role_id == 0 {
        "default"
    } else {
        "role"
    }
    .to_string();
    Ok(UiamWidgetLayoutVo {
        source,
        role_id: row.role_id.to_string(),
        role_name: row.role_name,
        name: row.name,
        version: row.version,
        items,
    })
}

/// # 指定 roleId 的原始布局（管理界面编辑用）
///
/// 与生效布局不同：这里不查用户偏好、不查 adm 角色，只按 `role_id` 取库里那份，
/// 供管理员在桌面编辑里直接改。`role_id=0` 是默认布局；没配过返回 `None`，
/// 前端会拿默认布局当新布局的模板。停用的布局也返回，管理员要能把它改回来。
pub async fn managed_layout(role_id: u64) -> Result<Option<UiamWidgetLayoutVo>, SvcError> {
    let db = get_db_conn()?;
    let id = to_i64(role_id)?;
    let row = LayoutEntity::find()
        .filter(LayoutColumn::RoleId.eq(id))
        .one(db.as_ref())
        .await
        .map_err(db_err)?;
    Ok(row.map(|row| UiamWidgetLayoutVo {
        source: if row.role_id == 0 { "default" } else { "role" }.to_string(),
        role_id: row.role_id.to_string(),
        role_name: row.role_name,
        name: row.name,
        version: row.version,
        items: parse_stored_items(&row.items),
    }))
}

/// # 保存默认/角色布局
pub async fn save_layout(
    dto: UiamWidgetLayoutSaveDto,
    operator_id: u64,
) -> Result<UiamWidgetLayoutVo, SvcError> {
    validate_layout(&dto)?;
    let db = get_db_conn()?;
    let operator = to_i64(operator_id)?;
    let role_id = to_i64(dto.role_id.value())?;
    let now = wheel_rs::time_utils::now_ms() as i64;
    let items_json = serde_json::to_string(&dto.items)
        .map_err(|err| SvcError::Runtime(anyhow::anyhow!("布局序列化失败：{err}")))?;

    let existing = LayoutEntity::find()
        .filter(LayoutColumn::RoleId.eq(role_id))
        .one(db.as_ref())
        .await
        .map_err(db_err)?;
    let row = match existing {
        Some(row) => {
            // 编辑内容与启停状态分离：保存布局不能把管理员刻意停用的角色布局重新启用。
            // 如需停用/启用，应在列表提供独立操作（当前桌面编辑不提供该开关）。
            let enabled = row.enabled;
            let mut active: LayoutActive = row.into();
            active.role_name = Set(dto.role_name.clone());
            active.name = Set(dto.name.clone());
            active.items = Set(items_json);
            active.version = Set(dto.version);
            active.enabled = Set(enabled);
            active.remark = Set(dto.remark.clone());
            active.updater_id = Set(operator);
            active.update_ms = Set(now);
            active.update(db.as_ref()).await.map_err(db_err)?
        }
        None => {
            UiamWidgetLayoutDao::insert(
                LayoutActive {
                    role_id: Set(role_id),
                    role_name: Set(dto.role_name.clone()),
                    name: Set(dto.name.clone()),
                    items: Set(items_json),
                    version: Set(dto.version),
                    enabled: Set(dto.enabled),
                    remark: Set(dto.remark.clone()),
                    creater_id: Set(operator),
                    create_ms: Set(now),
                    updater_id: Set(operator),
                    update_ms: Set(now),
                    ..Default::default()
                },
                db.as_ref(),
            )
            .await
            .map_err(SvcError::from)?
        }
    };
    Ok(UiamWidgetLayoutVo {
        source: if row.role_id == 0 { "default" } else { "role" }.to_string(),
        role_id: row.role_id.to_string(),
        role_name: row.role_name,
        name: row.name,
        version: row.version,
        items: parse_stored_items(&row.items),
    })
}

/// # 读用户偏好里的布局
///
/// 兼容历史格式：老布局用 `id` 表示内置组件，新格式用 `source` + `code`。
fn parse_user_items(value: &Value) -> Option<Vec<UiamLayoutItemVo>> {
    let items = value.get("items")?.as_array()?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let source = item
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or(SOURCE_UIAM)
            .to_string();
        let code = item
            .get("code")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)?
            .to_string();
        let size = item.get("size")?.as_str()?.to_string();
        let x = item.get("x")?.as_f64()?;
        let y = item.get("y")?.as_f64()?;
        out.push(UiamLayoutItemVo { source, code, size, x, y });
    }
    if out.len() > MAX_ITEMS {
        return None;
    }
    Some(out)
}

fn parse_stored_items(json: &str) -> Vec<UiamLayoutItemVo> {
    match serde_json::from_str::<Vec<UiamLayoutItemVo>>(json) {
        Ok(items) => items,
        Err(err) => {
            warn!("桌面布局 JSON 无法解析，按空布局处理：{err}");
            Vec::new()
        }
    }
}

fn validate_widget(dto: &UiamWidgetRegisterDto) -> Result<(), SvcError> {
    let source = dto.source.trim();
    if source.is_empty() || source.eq_ignore_ascii_case(SOURCE_UIAM) {
        return Err(invalid("source", "来源不能为空，且 uiam 为内置保留来源"));
    }
    if !valid_code(&dto.code) {
        return Err(invalid("code", "组件编码只允许字母、数字、_ 和 -"));
    }
    if dto.name.trim().is_empty() {
        return Err(invalid("name", "组件名称不能为空"));
    }
    if !VALID_RENDER_TYPES.contains(&dto.render_type.as_str()) {
        return Err(invalid(
            "renderType",
            format!("未知渲染类型，只允许 {}", VALID_RENDER_TYPES.join(" / ")),
        ));
    }
    if dto.render_type == "builtin" {
        return Err(invalid(
            "renderType",
            "builtin 仅供 uiam 内置组件使用，应用请注册 iframe / data / placeholder",
        ));
    }
    if !VALID_SIZES.contains(&dto.default_size.as_str()) {
        return Err(invalid("defaultSize", "默认尺寸必须是 small/medium/large/xl"));
    }
    for size in &dto.sizes {
        if !VALID_SIZES.contains(&size.as_str()) {
            return Err(invalid("sizes", format!("未知尺寸 `{size}`")));
        }
    }
    if dto.description.chars().count() > 255 || dto.name.chars().count() > 64 {
        return Err(invalid("name", "名称或说明超长"));
    }
    Ok(())
}

fn validate_layout(dto: &UiamWidgetLayoutSaveDto) -> Result<(), SvcError> {
    if dto.name.trim().is_empty() {
        return Err(invalid("name", "布局名称不能为空"));
    }
    if dto.items.len() > MAX_ITEMS {
        return Err(invalid("items", format!("一个布局最多 {MAX_ITEMS} 个组件")));
    }
    let mut seen = HashSet::new();
    for item in &dto.items {
        if item.source.trim().is_empty() || !valid_code(&item.code) {
            return Err(invalid("items", "组件来源或编码非法"));
        }
        if !VALID_SIZES.contains(&item.size.as_str()) {
            return Err(invalid("items", format!("未知尺寸 `{}`", item.size)));
        }
        if !item.x.is_finite() || !item.y.is_finite() || item.x < 0.0 || item.y < 0.0 {
            return Err(invalid("items", "坐标必须是非负有限数"));
        }
        if !seen.insert((item.source.clone(), item.code.clone())) {
            return Err(invalid("items", "同一个组件不能重复放入布局"));
        }
    }
    Ok(())
}

fn valid_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 64
        && code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn to_i64(id: u64) -> Result<i64, SvcError> {
    i64::try_from(id).map_err(|_| {
        SvcError::Validation(
            validator::ValidationError::new("id").with_message(Cow::Borrowed("ID 超出范围")),
        )
    })
}

fn invalid(code: &'static str, message: impl Into<String>) -> SvcError {
    SvcError::Validation(
        validator::ValidationError::new(code).with_message(Cow::Owned(message.into())),
    )
}

fn db_err(err: sea_orm::DbErr) -> SvcError {
    SvcError::from(DaoError::parse_db_err(err))
}
