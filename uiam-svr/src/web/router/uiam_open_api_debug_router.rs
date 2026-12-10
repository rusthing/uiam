use robotech::macros::router;

#[router(routes [
    ("/uiam/open-api-debug/run", post(debug_open_api_handler))
])]
struct UiamOpenApiDebugRouter;
