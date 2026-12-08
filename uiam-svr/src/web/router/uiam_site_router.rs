//! # 站点配置路由

#![allow(unused_imports)]

use robotech::macros::router;

#[router(routes [
    ("/uiam/site/public", get(get_site_handler)),
    ("/uiam/site", put(save_site_handler)),
    ("/uiam/site/icon", get(get_site_icon_handler))
])]
struct UiamSiteRouter;
