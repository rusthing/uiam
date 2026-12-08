//! # 桌面组件目录路由

#![allow(unused_imports)]

use robotech::macros::router;

#[router(routes [
    ("/uiam/widgets", get(list_widgets_handler)),
    ("/uiam/widgets/register", post(register_widget_handler)),
    ("/uiam/widgets/layout", get(get_layout_handler)),
    ("/uiam/widgets/layout/manage", get(get_managed_layout_handler)),
    ("/uiam/widgets/layout", put(save_layout_handler))
])]
struct UiamWidgetRouter;
