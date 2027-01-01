use robotech::macros::vo;

/// 开放 API 授权。
///
/// **不包含 `private_key`**，任何列表/详情/检索接口都不会回显私钥。
/// 编辑时私钥留空表示保留原值；新记录是否需要私钥由发布校验与实际响应签名决定。
#[vo]
pub struct UiamOpenApiCredentialVo {
    pub id: u64,
    pub gateway_id: u64,
    pub org_id: Option<u64>,
    pub code: String,
    pub sign_user_id: String,
    pub public_key: String,
    pub sort_order: i32,
    pub enabled: bool,
    /// 重放防护开关
    pub replay_protect: bool,
    /// 允许的请求时间偏差（毫秒）；0 表示不校验
    pub replay_window_ms: i32,
    pub remark: Option<String>,
    pub creater_id: u64,
    pub create_ms: u64,
    pub updater_id: u64,
    pub update_ms: u64,
}
