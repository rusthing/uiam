use robotech::macros::router;

#[router(routes [
    ("/uiam/open-api-call-log/page", get(page_call_log_handler))
])]
struct UiamOpenApiCallLogRouter;
