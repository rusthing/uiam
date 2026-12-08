//! # 站点配置 VO
//!
//! `null` 表示对应 option 未配置（或值为空白），由前端继续应用部署环境变量
//! 和内置默认值。公开接口也使用这一结构，不暴露 option 表的其它内容。

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamSiteConfigVo {
    /// 已配置的站点标题；`null` = 未配置
    pub name: Option<String>,
    /// 已配置的图标；`null` = 未配置
    pub icon: Option<String>,
}
