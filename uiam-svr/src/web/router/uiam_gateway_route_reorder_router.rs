//! # 网关路由重排路由
//!
//! 一条：`POST /uiam/gateway-route/reorder`。
//!
//! 与 CRUD 的 `/uiam/gateway-route/{id}` 段数不同（三段 vs 两段），
//! axum 静态段优先，不存在把 `reorder` 当成 id 的可能。

#![allow(unused_imports)]

use robotech::macros::router;

#[router(routes [
    ("/uiam/gateway-route/reorder", post(reorder_route_handler))
])]
struct UiamGatewayRouteReorderRouter;
