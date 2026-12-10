use robotech::macros::svc;
use uiam_api::dto::{UiamOpenApiRuleAddDto, UiamOpenApiRuleModifyDto};

use crate::mo::uiam_open_api_credential::Entity as CredentialEntity;

/// 开放 API 限流规则；CRUD 与检索由宏生成。
#[svc(
    before_add = prepare_rule_on_add,
    before_modify = prepare_rule_on_modify
)]
pub struct UiamOpenApiRuleSvc;

fn validation_error(message: impl Into<String>) -> robotech::svc::SvcError {
    robotech::svc::SvcError::Validation(
        validator::ValidationError::new("uiam_open_api_rule_invalid")
            .with_message(std::borrow::Cow::Owned(message.into())),
    )
}

async fn validate_values<C>(
    gateway_id: u64,
    credential_id: Option<u64>,
    scope: &str,
    method: Option<&str>,
    path: Option<&str>,
    resource_code: &str,
    quantity: i32,
    time_cycle: i32,
    db: &C,
) -> Result<(), robotech::svc::SvcError>
where
    C: ConnectionTrait + Sync,
{
    if resource_code.trim().is_empty() {
        return Err(validation_error("资源编码不能为空"));
    }
    if !(1..=1_000_000_000).contains(&quantity) {
        return Err(validation_error("限制数必须在 1..=1000000000 之间"));
    }
    if !(1..=86_400).contains(&time_cycle) {
        return Err(validation_error("时间周期必须在 1..=86400 秒之间"));
    }
    if !matches!(scope, "credential" | "route_credential" | "global") {
        return Err(validation_error(
            "scope 只能是 credential / route_credential / global",
        ));
    }
    if scope == "route_credential" {
        if method.unwrap_or("").is_empty() || path.unwrap_or("").is_empty() {
            return Err(validation_error(
                "route_credential 规则必须填写 method 与 path",
            ));
        }
    }
    if let Some(credential_id) = credential_id {
        let id = i64::try_from(credential_id).map_err(|_| validation_error("授权 ID 无效"))?;
        let credential = CredentialEntity::find_by_id(id)
            .one(db)
            .await
            .map_err(|e| {
                robotech::svc::SvcError::Runtime(anyhow::anyhow!("查询关联授权失败: {e}"))
            })?
            .ok_or_else(|| validation_error("关联授权不存在"))?;
        if credential.gateway_id
            != i64::try_from(gateway_id).map_err(|_| validation_error("网关 ID 无效"))?
        {
            return Err(validation_error("授权与规则必须属于同一个网关实例"));
        }
    }
    Ok(())
}

async fn prepare_rule_on_add<C>(
    mut dto: UiamOpenApiRuleAddDto,
    db: &C,
) -> Result<UiamOpenApiRuleAddDto, robotech::svc::SvcError>
where
    C: ConnectionTrait + Sync,
{
    let gateway_id = dto
        .gateway_id
        .map(|v| v.0)
        .ok_or_else(|| validation_error("网关实例不能为空"))?;
    let credential_id = dto.credential_id.flatten().map(|v| v.0);
    let resource_code = dto
        .resource_code
        .clone()
        .unwrap_or_default()
        .trim()
        .to_string();
    let scope = dto.scope.clone().unwrap_or_default().trim().to_string();
    let method = dto
        .method
        .clone()
        .flatten()
        .map(|v| v.trim().to_uppercase())
        .filter(|v| !v.is_empty());
    let path = dto
        .path
        .clone()
        .flatten()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    let quantity = dto.quantity.unwrap_or(0);
    let time_cycle = dto.time_cycle.unwrap_or(0);
    validate_values(
        gateway_id,
        credential_id,
        &scope,
        method.as_deref(),
        path.as_deref(),
        &resource_code,
        quantity,
        time_cycle,
        db,
    )
    .await?;
    dto.resource_code = Some(resource_code);
    dto.scope = Some(scope);
    dto.method = Some(method);
    dto.path = Some(path);
    dto.quantity = Some(quantity);
    dto.time_cycle = Some(time_cycle);
    Ok(dto)
}

async fn prepare_rule_on_modify<C>(
    mut dto: UiamOpenApiRuleModifyDto,
    db: &C,
) -> Result<UiamOpenApiRuleModifyDto, robotech::svc::SvcError>
where
    C: ConnectionTrait + Sync,
{
    let id = dto.id.ok_or_else(|| validation_error("规则 ID 不能为空"))?;
    let id_i64 = i64::try_from(id.0).map_err(|_| validation_error("规则 ID 无效"))?;
    let existing = crate::mo::uiam_open_api_rule::Entity::find_by_id(id_i64)
        .one(db)
        .await
        .map_err(|e| robotech::svc::SvcError::Runtime(anyhow::anyhow!("查询规则失败: {e}")))?
        .ok_or_else(|| robotech::svc::SvcError::NotFound("规则不存在".to_string()))?;

    let gateway_id = dto
        .gateway_id
        .map(|v| v.0)
        .unwrap_or(existing.gateway_id as u64);
    let credential_id = match dto.credential_id {
        Some(Some(value)) => Some(value.0),
        Some(None) => None,
        None => existing.credential_id.map(|v| v as u64),
    };
    let scope = dto.scope.clone().unwrap_or(existing.scope);
    let method = match dto.method.as_ref() {
        Some(Some(v)) => Some(v.trim().to_uppercase()),
        Some(None) => None,
        None => existing.method,
    };
    let path = match dto.path.as_ref() {
        Some(Some(v)) => Some(v.trim().to_string()),
        Some(None) => None,
        None => existing.path,
    };
    let resource_code = dto
        .resource_code
        .clone()
        .unwrap_or(existing.resource_code);
    let quantity = dto.quantity.unwrap_or(existing.quantity);
    let time_cycle = dto.time_cycle.unwrap_or(existing.time_cycle);

    validate_values(
        gateway_id,
        credential_id,
        &scope,
        method.as_deref(),
        path.as_deref(),
        &resource_code,
        quantity,
        time_cycle,
        db,
    )
    .await?;

    if let Some(value) = dto.resource_code.as_mut() {
        *value = value.trim().to_string();
    }
    if let Some(value) = dto.scope.as_mut() {
        *value = value.trim().to_string();
    }
    if let Some(Some(value)) = dto.method.as_mut() {
        *value = value.trim().to_uppercase();
    }
    if let Some(Some(value)) = dto.path.as_mut() {
        *value = value.trim().to_string();
    }
    Ok(dto)
}
