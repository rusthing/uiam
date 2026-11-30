use robotech::macros::api_doc;

/// # 网关路由重排 OpenAPI 文档
///
/// 重排是动作接口，不是 CRUD，单独一份文档。对应的路由树是
/// `UiamGatewayRouteReorderRouter`。`#[api_doc]` 不自动枚举 handler，
/// 新增接口时路由和这里两处都要加。
#[api_doc(reorder_route_handler)]
pub struct UiamGatewayRouteReorderApiDoc;
