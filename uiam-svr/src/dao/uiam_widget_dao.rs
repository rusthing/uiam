use robotech::macros::dao;

/// # 桌面组件定义 DAO
///
/// ## 唯一约束
/// - `(source, widget_code)`：来源内编码唯一，应用注册走 upsert
#[dao(
    unique_keys: [
        ("source,widget_code", "来源内组件编码"),
    ],
)]
pub struct UiamWidgetDao;
