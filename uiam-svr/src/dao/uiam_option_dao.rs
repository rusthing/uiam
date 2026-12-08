use robotech::macros::dao;

/// # 全局选项 DAO
///
/// `code` 全局唯一，站点配置等平台级参数一个编码只有一行。
#[dao(
    unique_keys: [
        ("code", "选项编码"),
    ],
)]
pub struct UiamOptionDao;
