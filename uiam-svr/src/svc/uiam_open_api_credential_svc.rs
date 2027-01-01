use robotech::macros::svc;
use sea_orm::EntityTrait;
use uiam_api::dto::{UiamOpenApiCredentialAddDto, UiamOpenApiCredentialModifyDto};

use crate::mo::uiam_open_api_credential::Entity as CredentialEntity;

/// 开放 API 授权服务。
#[svc(
    before_add = prepare_credential_on_add,
    before_modify = prepare_credential_on_modify,
    before_del_by_id = reject_delete_when_referenced
)]
pub struct UiamOpenApiCredentialSvc;

fn validation_error(message: impl Into<String>) -> robotech::svc::SvcError {
    robotech::svc::SvcError::Validation(
        validator::ValidationError::new("uiam_open_api_credential_invalid")
            .with_message(std::borrow::Cow::Owned(message.into())),
    )
}

fn validate_key_pair(
    user_id: &str,
    public_key: &str,
    private_key: Option<&str>,
) -> Result<(), robotech::svc::SvcError> {
    gatex_svr::gatex::OpenApiVerifier::new(user_id, public_key)
        .map_err(|e| validation_error(format!("SM2 公钥无效: {e}")))?;
    if let Some(private_key) = private_key.map(str::trim).filter(|v| !v.is_empty()) {
        gatex_svr::gatex::OpenApiSigner::new(user_id, private_key)
            .map_err(|e| validation_error(format!("SM2 私钥无效: {e}")))?;
    }
    Ok(())
}

async fn prepare_credential_on_add<C>(
    mut dto: UiamOpenApiCredentialAddDto,
    _db: &C,
) -> Result<UiamOpenApiCredentialAddDto, robotech::svc::SvcError>
where
    C: ConnectionTrait + Sync,
{
    let code = dto.code.clone().unwrap_or_default().trim().to_string();
    let user_id = dto
        .sign_user_id
        .clone()
        .unwrap_or_default()
        .trim()
        .to_string();
    let public_key = dto
        .public_key
        .clone()
        .unwrap_or_default()
        .trim()
        .to_string();
    if code.is_empty() || user_id.is_empty() || public_key.is_empty() {
        return Err(validation_error("授权编码、签名用户ID、公钥不能为空"));
    }
    let sort_order = dto.sort_order.unwrap_or(0);
    if sort_order < 0 {
        return Err(validation_error("排序号不能为负数"));
    }
    if dto.replay_window_ms.is_some_and(|value| value < 0) {
        return Err(validation_error("重放窗口不能为负数（0 表示不校验）"));
    }
    let private_key = dto.private_key.clone().flatten();
    validate_key_pair(&user_id, &public_key, private_key.as_deref())?;
    dto.code = Some(code);
    dto.sign_user_id = Some(user_id);
    dto.public_key = Some(public_key);
    dto.sort_order = Some(sort_order);
    if let Some(Some(key)) = dto.private_key.as_mut() {
        *key = key.trim().to_string();
    }
    Ok(dto)
}

async fn reject_delete_when_referenced<C>(
    id: robotech::api::U64,
    db: &C,
) -> Result<robotech::api::U64, robotech::svc::SvcError>
where
    C: ConnectionTrait + Sync,
{
    use sea_orm::{ColumnTrait, QueryFilter};
    let id_i64 = i64::try_from(id.0).map_err(|_| validation_error("授权 ID 无效"))?;
    let referenced = crate::mo::uiam_open_api_rule::Entity::find()
        .filter(crate::mo::uiam_open_api_rule::Column::CredentialId.eq(id_i64))
        .one(db)
        .await
        .map_err(|e| robotech::svc::SvcError::Runtime(anyhow::anyhow!("检查授权引用失败: {e}")))?;
    if referenced.is_some() {
        return Err(validation_error(
            "该授权已被限流规则引用，请先删除或解除规则关联",
        ));
    }
    Ok(id)
}

async fn prepare_credential_on_modify<C>(
    mut dto: UiamOpenApiCredentialModifyDto,
    db: &C,
) -> Result<UiamOpenApiCredentialModifyDto, robotech::svc::SvcError>
where
    C: ConnectionTrait + Sync,
{
    let id = dto
        .id
        .ok_or_else(|| validation_error("授权 ID 不能为空"))?;
    let id_i64 = i64::try_from(id.0).map_err(|_| validation_error("授权 ID 无效"))?;
    let existing = CredentialEntity::find_by_id(id_i64)
        .one(db)
        .await
        .map_err(|e| robotech::svc::SvcError::Runtime(anyhow::anyhow!("查询开放 API 授权失败: {e}")))?
        .ok_or_else(|| robotech::svc::SvcError::NotFound("授权记录不存在".to_string()))?;

    if let Some(code) = dto.code.as_mut() {
        *code = code.trim().to_string();
        if code.is_empty() {
            return Err(validation_error("授权编码不能为空"));
        }
    }
    if let Some(user_id) = dto.sign_user_id.as_mut() {
        *user_id = user_id.trim().to_string();
        if user_id.is_empty() {
            return Err(validation_error("签名用户ID不能为空"));
        }
    }
    if let Some(public_key) = dto.public_key.as_mut() {
        *public_key = public_key.trim().to_string();
        if public_key.is_empty() {
            return Err(validation_error("公钥不能为空"));
        }
    }
    if dto.sort_order.is_some_and(|value| value < 0) {
        return Err(validation_error("排序号不能为负数"));
    }
    if dto.replay_window_ms.is_some_and(|value| value < 0) {
        return Err(validation_error("重放窗口不能为负数（0 表示不校验）"));
    }

    // None = 未提交；Some(Some("")) = 表单留空。两者都保留原私钥。
    // 只有显式 JSON null（Some(None)）才清除。
    let preserve = match &dto.private_key {
        None => true,
        Some(Some(value)) => value.trim().is_empty(),
        Some(None) => false,
    };
    if preserve {
        dto.private_key = Some(existing.private_key.clone());
    } else if let Some(Some(value)) = dto.private_key.as_mut() {
        *value = value.trim().to_string();
    }

    let user_id = dto
        .sign_user_id
        .clone()
        .unwrap_or(existing.sign_user_id);
    let public_key = dto.public_key.clone().unwrap_or(existing.public_key);
    let private_key = match dto.private_key.as_ref() {
        Some(Some(value)) if !value.is_empty() => Some(value.as_str()),
        _ => None,
    };
    validate_key_pair(&user_id, &public_key, private_key)?;
    Ok(dto)
}
