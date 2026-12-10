use robotech::macros::router;

#[router(routes [
    ("/uiam/open-api-route/reorder", post(reorder_open_api_route_handler))
])]
struct UiamOpenApiRouteReorderRouter;
