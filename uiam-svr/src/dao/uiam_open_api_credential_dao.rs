use robotech::macros::dao;

/// 开放 API 授权 DAO。
#[dao(
    foreign_keys: [
        ("gateway_id", "uiam_gateway", "网关实例"),
    ],
    unique_keys: [
        ("gateway_id,code", "实例内授权编码"),
    ],
)]
pub struct UiamOpenApiCredentialDao;
