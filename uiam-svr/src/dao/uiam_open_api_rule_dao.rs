use robotech::macros::dao;

/// 开放 API 限流规则 DAO。
#[dao(
    foreign_keys: [
        ("gateway_id", "uiam_gateway", "网关实例"),
        ("credential_id", "uiam_open_api_credential", "授权"),
    ],
)]
pub struct UiamOpenApiRuleDao;
