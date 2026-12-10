use robotech::macros::vo;

/// 开放 API 调用日志（gatex 经 NATS 上报）。
#[vo]
pub struct UiamOpenApiCallLogVo {
    pub id: u64,
    pub gateway_code: String,
    pub auth_code: Option<String>,
    pub method: String,
    pub src_uri: String,
    pub dest_uri: Option<String>,
    pub result: i32,
    pub success: bool,
    pub http_status: Option<i32>,
    pub cost_ms: i32,
    pub request_id: Option<String>,
    pub msg: Option<String>,
    pub create_ms: u64,
}

/// 调用日志分页结果。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamOpenApiCallLogPageVo {
    /// 命中总数
    pub total: u64,
    /// 当前页（从 1 开始）
    pub page: u32,
    /// 每页条数
    pub page_size: u32,
    /// 当前页数据，按时间倒序
    pub rows: Vec<UiamOpenApiCallLogVo>,
}

/// gatex 经 NATS 上报的调用日志载荷。
///
/// 字段与 `uiam_open_api_call_log` 一一对应，默认 snake_case，两端共用。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct OpenApiCallLogReport {
    pub gateway_code: String,
    pub auth_code: Option<String>,
    pub method: String,
    pub src_uri: String,
    pub dest_uri: Option<String>,
    pub result: i32,
    pub success: bool,
    pub http_status: Option<i32>,
    pub cost_ms: i32,
    pub request_id: Option<String>,
    pub msg: Option<String>,
    pub create_ms: i64,
}
