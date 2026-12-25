use robotech::macros::router;

#[router(routes [
    ("/uiam/api-catalog/overview", get(overview_handler)),
    ("/uiam/api-catalog/page", get(page_handler)),
    ("/uiam/api-catalog/stats", get(stats_handler)),
    ("/uiam/api-catalog/detail", get(detail_handler)),
    ("/uiam/api-catalog/refresh", post(refresh_handler))
])]
struct UiamApiCatalogRouter;
