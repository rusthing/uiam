use robotech::macros::sortable;

/// # 网关路由业务层
///
/// CRUD 全部由 `#[svc]` 生成；排序值由 `#[sortable]` 全托管：
///
/// - 新增取同监听器 `max(sort_no) + 1`；
/// - 修改忽略客户端排序值，改监听器时新组追加末尾、旧组紧凑；
/// - 删除 / 批量删除后同组前移，不留空洞；
/// - 手工调序走 `POST /uiam/gateway-route/reorder`，前端只提交整组 id 顺序。
///
/// 这样前端表单不必展示、也不必提交 `sort_no`——它的值就是匹配优先级，
/// 交给服务端按分组维护比让客户端算更安全。
#[sortable(
    kind = "flat",
    spec = "crate::svc::SORT_GATEWAY_ROUTE",
    group = "listener_id",
    sort = "sort_no"
)]
pub struct UiamGatewayRouteSvc;
