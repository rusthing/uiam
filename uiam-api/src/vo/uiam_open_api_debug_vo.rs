use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// 开放 API 联调结果：请求回显 + 网关响应。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamOpenApiDebugVo {
    /// 实际请求方法
    pub request_method: String,
    /// 实际请求 URL（含 query，签名已脱敏）
    pub request_url: String,
    /// 实际发送的 ApiTo（`sign` / `bizParam` 原样回显，便于对照）
    pub request_api_to: serde_json::Value,
    /// 响应 HTTP 状态码
    pub response_status: i32,
    /// 响应正文（最多 64 KiB）
    pub response_body: String,
    /// 响应正文是合法 JSON 时给出结构化值
    pub response_json: Option<serde_json::Value>,
    /// 响应是旧 `ApiTo` 信封时，解出的业务 JSON
    pub response_biz_param: Option<serde_json::Value>,
    /// 响应签名是否通过授权公钥校验；响应不是 `ApiTo` 时为 None
    pub signature_ok: Option<bool>,
    /// 响应耗时（毫秒）
    pub cost_ms: i64,
    /// 补充说明（例如响应签名无法验证）
    pub note: Option<String>,
}
