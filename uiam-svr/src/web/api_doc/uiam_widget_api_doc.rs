use robotech::macros::api_doc;

/// # 桌面组件目录 OpenAPI 文档
#[api_doc(
    list_widgets_handler,
    register_widget_handler,
    get_layout_handler,
    get_managed_layout_handler,
    save_layout_handler
)]
pub struct UiamWidgetApiDoc;
