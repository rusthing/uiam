use robotech::macros::vo;

/// 独立维护的开放 API 路由。
#[vo]
pub struct UiamOpenApiRouteVo {
    pub id: u64,
    pub gateway_id: u64,
    pub listener_id: u64,
    pub sort_order: i32,
    pub name: String,
    pub src_method: String,
    pub src_uri: String,
    pub dest_addr: String,
    pub dest_method: String,
    pub dest_uri: String,
    pub is_body: bool,
    pub enabled: bool,
    pub remark: Option<String>,
    pub creater_id: u64,
    pub create_ms: u64,
    pub updater_id: u64,
    pub update_ms: u64,
}
