use robotech::macros::dao;

/// # 桌面组件布局 DAO
///
/// ## 唯一约束
/// - `(role_id)`：`0` 一份默认布局，其余一个角色一份
#[dao(
    unique_keys: [
        ("role_id", "角色布局"),
    ],
)]
pub struct UiamWidgetLayoutDao;
