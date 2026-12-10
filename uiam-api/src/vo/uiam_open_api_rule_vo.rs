use robotech::macros::vo;

/// 开放 API 限流规则。
#[vo]
pub struct UiamOpenApiRuleVo {
    pub id: u64,
    pub gateway_id: u64,
    pub credential_id: Option<u64>,
    pub resource_code: String,
    pub scope: String,
    pub method: Option<String>,
    pub path: Option<String>,
    pub quantity: i32,
    pub time_cycle: i32,
    pub enabled: bool,
    pub remark: Option<String>,
    pub creater_id: u64,
    pub create_ms: u64,
    pub updater_id: u64,
    pub update_ms: u64,
}
