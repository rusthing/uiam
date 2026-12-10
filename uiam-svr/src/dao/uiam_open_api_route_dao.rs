use robotech::macros::dao;

/// 开放 API 路由 DAO。
#[dao(
    foreign_keys: [
        ("gateway_id", "uiam_gateway", "网关实例"),
        ("listener_id", "uiam_gateway_listener", "监听器"),
    ],
    unique_keys: [
        ("listener_id,src_method,src_uri", "同监听器内源方法与路径"),
    ],
)]
pub struct UiamOpenApiRouteDao;
