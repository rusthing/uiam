//! # 站点配置保存 DTO
//!
//! 标题或图标传空白字符串表示删除对应数据库选项、恢复代码默认值。
//! 两个字段每次都提交，设置页保存的是一份完整站点身份配置。

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamSiteConfigSaveDto {
    /// 站点标题；空白表示恢复默认标题
    pub name: String,
    /// 内置图标 id、图片 URL / 绝对路径；空白表示恢复默认图标
    pub icon: String,
}
