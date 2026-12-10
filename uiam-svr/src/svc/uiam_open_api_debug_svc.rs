//! # 开放 API 联调
//!
//! 后端代签代发：私钥从库里读，签名在服务端完成，私钥永不回显。
//! 发出去的就是一份标准旧协议 `ApiTo`，与真实调用方逐字段一致。

use gatex_svr::gatex::{ApiTo, OpenApiSigner, OpenApiVerifier, decode_biz_param};
use robotech::db::get_db_conn;
use robotech::svc::SvcError;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uiam_api::dto::UiamOpenApiDebugDto;
use uiam_api::vo::UiamOpenApiDebugVo;

use crate::mo::uiam_open_api_credential::Entity as CredentialEntity;

/// 响应正文回显上限
const MAX_BODY_BYTES: usize = 64 * 1024;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn bad_request(message: impl Into<String>) -> SvcError {
    SvcError::Validation(
        validator::ValidationError::new("uiam_open_api_debug_invalid")
            .with_message(std::borrow::Cow::Owned(message.into())),
    )
}

/// # 代签并发送一次开放 API 请求
///
/// ## 参数
/// - `dto`：网关实例、授权、目标地址、方法与路径、业务参数
///
/// ## 返回值
/// [`UiamOpenApiDebugVo`]：请求回显 + 响应正文 + 可选签名校验结论
pub async fn debug_open_api(dto: UiamOpenApiDebugDto) -> Result<UiamOpenApiDebugVo, SvcError> {
    let db = get_db_conn()?;
    let credential = CredentialEntity::find_by_id(dto.credential_id.0 as i64)
        .one(db.as_ref())
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("查询开放 API 授权失败: {e}")))?
        .ok_or_else(|| SvcError::NotFound("开放 API 授权不存在".to_string()))?;
    if credential.gateway_id != dto.gateway_id.0 as i64 {
        return Err(bad_request("授权不属于该网关实例"));
    }
    if !credential.enabled {
        return Err(bad_request("该授权已停用"));
    }
    let private_key = credential
        .private_key
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(|| bad_request("该授权没有配置私钥，无法代签"))?;

    let base_url = dto.base_url.trim().trim_end_matches('/').to_string();
    let path = dto.path.trim().to_string();
    if base_url.is_empty() {
        return Err(bad_request("目标网关地址不能为空"));
    }
    if !path.starts_with('/') {
        return Err(bad_request("请求路径必须以 / 开头"));
    }
    let method = dto
        .method
        .as_deref()
        .unwrap_or("POST")
        .trim()
        .to_ascii_uppercase();
    let is_body = dto.is_body.unwrap_or(true);
    let biz_param = dto.biz_param.unwrap_or_else(|| serde_json::json!({}));

    let signer = OpenApiSigner::new(&credential.sign_user_id, private_key)
        .map_err(|e| bad_request(format!("授权私钥不可用: {e}")))?;
    let api_to = signer
        .sign_biz_json(&credential.code, now_ms(), &biz_param)
        .map_err(|e| bad_request(format!("签名失败: {e}")))?;

    let endpoint = format!("{base_url}{path}");
    let mut url =
        reqwest::Url::parse(&endpoint).map_err(|e| bad_request(format!("目标地址不合法: {e}")))?;
    if !is_body || method == "GET" || method == "HEAD" {
        url.query_pairs_mut()
            .append_pair("authCode", &api_to.auth_code)
            .append_pair("requestTime", &api_to.request_time.to_string())
            .append_pair("bizParam", &api_to.biz_param)
            .append_pair("sign", &api_to.sign);
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("创建 HTTP 客户端失败: {e}")))?;

    let started = Instant::now();
    let request = match method.as_str() {
        "GET" | "HEAD" => client.request(
            reqwest::Method::from_bytes(method.as_bytes())
                .map_err(|_| bad_request("不支持的请求方法"))?,
            url.clone(),
        ),
        _ => {
            let builder = match method.as_str() {
                "POST" => client.post(url.clone()),
                "PUT" => client.put(url.clone()),
                "PATCH" => client.patch(url.clone()),
                "DELETE" => client.delete(url.clone()),
                _ => return Err(bad_request(format!("不支持的请求方法: {method}"))),
            };
            if is_body {
                builder
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(serde_json::to_string(&api_to).map_err(|e| {
                        SvcError::Runtime(anyhow::anyhow!("序列化 ApiTo 失败: {e}"))
                    })?)
            } else {
                builder
            }
        }
    };

    let response = request
        .send()
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("请求目标网关失败: {e}")))?;
    let status = response.status().as_u16() as i32;
    let body = response
        .bytes()
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("读取响应失败: {e}")))?;
    let cost_ms = started.elapsed().as_millis() as i64;

    let clipped = if body.len() > MAX_BODY_BYTES {
        &body[..MAX_BODY_BYTES]
    } else {
        &body[..]
    };
    let body_text = String::from_utf8_lossy(clipped).to_string();
    let response_json: Option<serde_json::Value> = serde_json::from_str(&body_text).ok();

    // 响应如果是旧 ApiTo 信封，尽力用授权公钥验证并解出业务 JSON。
    let mut response_biz_param = None;
    let mut signature_ok = None;
    let mut note = None;
    if let Some(value) = response_json.as_ref() {
        if value.get("sign").is_some() && value.get("bizParam").is_some() {
            match serde_json::from_value::<ApiTo>(value.clone()) {
                Ok(resp_api_to) => {
                    let decoded = decode_biz_param(&resp_api_to.biz_param).ok();
                    response_biz_param = decoded;
                    match OpenApiVerifier::new(&credential.sign_user_id, &credential.public_key) {
                        Ok(verifier) => match verifier.verify_api_to(&resp_api_to) {
                            Ok(()) => signature_ok = Some(true),
                            Err(e) => {
                                signature_ok = Some(false);
                                note = Some(format!("响应签名校验失败: {e}"));
                            }
                        },
                        Err(e) => {
                            note = Some(format!("授权公钥不可用，未校验响应签名: {e}"));
                        }
                    }
                }
                Err(e) => {
                    note = Some(format!("响应看起来像 ApiTo，但字段不完整: {e}"));
                }
            }
        }
    }
    if body.len() > MAX_BODY_BYTES {
        note = Some(match note {
            Some(existing) => format!("{existing}；响应正文已截断至 64 KiB"),
            None => "响应正文已截断至 64 KiB".to_string(),
        });
    }

    Ok(UiamOpenApiDebugVo {
        request_method: method,
        request_url: url.to_string(),
        request_api_to: serde_json::to_value(&api_to)
            .map_err(|e| SvcError::Runtime(anyhow::anyhow!("序列化请求回显失败: {e}")))?,
        response_status: status,
        response_body: body_text,
        response_json,
        response_biz_param,
        signature_ok,
        cost_ms,
        note,
    })
}
