use robotech::api::U64;
use serde::Deserialize;
use utoipa::ToSchema;

/// 调用日志分页查询。
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamOpenApiCallLogQuery {
    /// 网关配置标识（data_id 去掉扩展名）
    pub gateway_code: String,
    /// 按 authCode 精确筛选
    #[serde(default)]
    pub auth_code: Option<String>,
    /// 按请求方法筛选
    #[serde(default)]
    pub method: Option<String>,
    /// 只看成功 / 失败
    #[serde(default)]
    pub success: Option<bool>,
    /// 起始时间（毫秒，含）
    #[serde(default)]
    pub from_ms: Option<u64>,
    /// 结束时间（毫秒，含）
    #[serde(default)]
    pub to_ms: Option<u64>,
    /// 页码，从 1 开始；缺省 1
    #[serde(default)]
    pub page: Option<u32>,
    /// 每页条数；缺省 50，最大 200
    #[serde(default)]
    pub page_size: Option<u32>,
}

/// 开放 API 联调请求。
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamOpenApiDebugDto {
    /// 网关实例 ID（用于校验授权归属）
    pub gateway_id: U64,
    /// 使用哪个授权（authCode + 私钥）
    pub credential_id: U64,
    /// 目标网关根地址，如 `http://127.0.0.1:8080`
    pub base_url: String,
    /// 源请求方法，缺省 POST
    #[serde(default)]
    pub method: Option<String>,
    /// 源请求路径，以 `/` 开头
    pub path: String,
    /// 业务参数（JSON 对象）
    #[serde(default)]
    pub biz_param: Option<serde_json::Value>,
    /// 是否把 ApiTo 放 body；缺省 true。false 时四个字段放 query。
    #[serde(default)]
    pub is_body: Option<bool>,
}
