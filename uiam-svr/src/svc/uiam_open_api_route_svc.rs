use robotech::macros::svc;
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder};
use std::borrow::Cow;
use uiam_api::dto::{UiamOpenApiRouteAddDto, UiamOpenApiRouteModifyDto};

use crate::mo::uiam_gateway_listener::Entity as ListenerEntity;
use crate::mo::uiam_open_api_route::Entity as RouteEntity;

/// 开放 API 路由服务。
///
/// 排序值由服务端按监听器分组维护：新增取 `max(sort_order) + 1`，修改时若
/// 换了监听器则追加到新组末尾。删除后不做紧凑处理——渲染按 `sort_order`
/// 排序，空洞不影响语义；前端重排接口会整组写回 `0..n`。
#[svc(
    before_add = prepare_route_on_add,
    before_modify = prepare_route_on_modify
)]
pub struct UiamOpenApiRouteSvc;

fn validation_error(message: impl Into<String>) -> SvcError {
    SvcError::Validation(
        validator::ValidationError::new("uiam_open_api_route_invalid")
            .with_message(Cow::Owned(message.into())),
    )
}

fn normalize_method(raw: &str) -> Result<String, SvcError> {
    let method = raw.trim().to_ascii_uppercase();
    const ALLOWED: [&str; 7] = ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"];
    if !ALLOWED.contains(&method.as_str()) {
        return Err(validation_error(format!("不支持的 HTTP 方法: {raw}")));
    }
    Ok(method)
}

fn required_text(value: Option<String>, field: &str) -> Result<String, SvcError> {
    let text = value.unwrap_or_default().trim().to_string();
    if text.is_empty() {
        return Err(validation_error(format!("{field}不能为空")));
    }
    Ok(text)
}

fn validate_src_uri(value: &str) -> Result<(), SvcError> {
    if !value.starts_with('/') {
        return Err(validation_error("源路径必须以 / 开头"));
    }
    if value.chars().count() > 300 {
        return Err(validation_error("源路径长度不能超过 300"));
    }
    Ok(())
}

fn validate_dest_uri(value: &str) -> Result<(), SvcError> {
    if !value.starts_with('/') {
        return Err(validation_error("上游路径必须以 / 开头"));
    }
    if value.chars().count() > 300 {
        return Err(validation_error("上游路径长度不能超过 300"));
    }
    Ok(())
}

fn validate_dest_addr(value: &str) -> Result<(), SvcError> {
    if value.contains("://") {
        return Err(validation_error(
            "上游地址只填 host 或 host:port，不要带协议前缀",
        ));
    }
    if value.chars().count() > 100 {
        return Err(validation_error("上游地址长度不能超过 100"));
    }
    Ok(())
}

async fn ensure_listener<C>(db: &C, gateway_id: i64, listener_id: i64) -> Result<(), SvcError>
where
    C: ConnectionTrait + Sync,
{
    let listener = ListenerEntity::find_by_id(listener_id)
        .one(db)
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("查询监听器失败: {e}")))?
        .ok_or_else(|| validation_error(format!("监听器#{listener_id}不存在")))?;
    if listener.gateway_id != gateway_id {
        return Err(validation_error("监听器不属于该网关实例"));
    }
    Ok(())
}

async fn next_sort_order<C>(db: &C, listener_id: i64) -> Result<i32, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let max = RouteEntity::find()
        .filter(crate::mo::uiam_open_api_route::Column::ListenerId.eq(listener_id))
        .order_by_desc(crate::mo::uiam_open_api_route::Column::SortOrder)
        .one(db)
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("查询开放 API 路由排序失败: {e}")))?;
    Ok(max.map(|row| row.sort_order + 1).unwrap_or(0))
}

async fn prepare_route_on_add<C>(
    mut dto: UiamOpenApiRouteAddDto,
    db: &C,
) -> Result<UiamOpenApiRouteAddDto, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let gateway_id = dto
        .gateway_id
        .ok_or_else(|| validation_error("网关实例 ID 不能为空"))?;
    let listener_id = dto
        .listener_id
        .ok_or_else(|| validation_error("监听器 ID 不能为空"))?;
    let gateway_id_i64 =
        i64::try_from(gateway_id.0).map_err(|_| validation_error("网关实例 ID 无效"))?;
    let listener_id_i64 =
        i64::try_from(listener_id.0).map_err(|_| validation_error("监听器 ID 无效"))?;
    ensure_listener(db, gateway_id_i64, listener_id_i64).await?;

    let name = required_text(dto.name.clone(), "名称")?;
    let src_method = normalize_method(&required_text(dto.src_method.clone(), "源方法")?)?;
    let src_uri = required_text(dto.src_uri.clone(), "源路径")?;
    let dest_addr = required_text(dto.dest_addr.clone(), "上游地址")?;
    let dest_method = normalize_method(&required_text(dto.dest_method.clone(), "上游方法")?)?;
    let dest_uri = required_text(dto.dest_uri.clone(), "上游路径")?;
    validate_src_uri(&src_uri)?;
    validate_dest_addr(&dest_addr)?;
    validate_dest_uri(&dest_uri)?;
    if name.chars().count() > 50 {
        return Err(validation_error("名称长度不能超过 50"));
    }

    dto.sort_order = Some(next_sort_order(db, listener_id_i64).await?);
    dto.name = Some(name);
    dto.src_method = Some(src_method);
    dto.src_uri = Some(src_uri);
    dto.dest_addr = Some(dest_addr);
    dto.dest_method = Some(dest_method);
    dto.dest_uri = Some(dest_uri);
    if let Some(Some(remark)) = dto.remark.as_mut() {
        *remark = remark.trim().to_string();
    }
    Ok(dto)
}

async fn prepare_route_on_modify<C>(
    mut dto: UiamOpenApiRouteModifyDto,
    db: &C,
) -> Result<UiamOpenApiRouteModifyDto, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let id = dto.id.ok_or_else(|| validation_error("路由 ID 不能为空"))?;
    let id_i64 = i64::try_from(id.0).map_err(|_| validation_error("路由 ID 无效"))?;
    let existing = RouteEntity::find_by_id(id_i64)
        .one(db)
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("查询开放 API 路由失败: {e}")))?
        .ok_or_else(|| SvcError::NotFound("开放 API 路由不存在".to_string()))?;

    let name = match dto.name.clone() {
        Some(value) => required_text(Some(value), "名称")?,
        None => existing.name.clone(),
    };
    let src_method = match dto.src_method.clone() {
        Some(value) => normalize_method(&required_text(Some(value), "源方法")?)?,
        None => existing.src_method.clone(),
    };
    let src_uri = match dto.src_uri.clone() {
        Some(value) => required_text(Some(value), "源路径")?,
        None => existing.src_uri.clone(),
    };
    let dest_addr = match dto.dest_addr.clone() {
        Some(value) => required_text(Some(value), "上游地址")?,
        None => existing.dest_addr.clone(),
    };
    let dest_method = match dto.dest_method.clone() {
        Some(value) => normalize_method(&required_text(Some(value), "上游方法")?)?,
        None => existing.dest_method.clone(),
    };
    let dest_uri = match dto.dest_uri.clone() {
        Some(value) => required_text(Some(value), "上游路径")?,
        None => existing.dest_uri.clone(),
    };
    validate_src_uri(&src_uri)?;
    validate_dest_addr(&dest_addr)?;
    validate_dest_uri(&dest_uri)?;
    if name.chars().count() > 50 {
        return Err(validation_error("名称长度不能超过 50"));
    }

    let listener_id_i64 = match dto.listener_id {
        Some(value) => i64::try_from(value.0).map_err(|_| validation_error("监听器 ID 无效"))?,
        None => existing.listener_id,
    };
    if listener_id_i64 != existing.listener_id {
        ensure_listener(db, existing.gateway_id, listener_id_i64).await?;
        dto.sort_order = Some(next_sort_order(db, listener_id_i64).await?);
    }

    dto.name = Some(name);
    dto.src_method = Some(src_method);
    dto.src_uri = Some(src_uri);
    dto.dest_addr = Some(dest_addr);
    dto.dest_method = Some(dest_method);
    dto.dest_uri = Some(dest_uri);
    if let Some(Some(remark)) = dto.remark.as_mut() {
        *remark = remark.trim().to_string();
    }
    Ok(dto)
}
