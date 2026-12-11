//! # 桌面组件目录 DTO
//!
//! 应用注册定义、管理员维护默认/角色布局。编码统一用 camelCase 下发到前端。

use robotech::api::U64;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// # 应用注册 widget 定义
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamWidgetRegisterDto {
    /// 来源：应用编码；`uiam` 保留给内置定义，接口拒绝覆盖
    pub source: String,
    /// 应用编码（adm_app.code），可与来源相同
    #[serde(default)]
    pub app_code: Option<String>,
    /// 来源内唯一编码
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// 分类：生活 / 概览 / 发布 / 快捷 / 其它
    #[serde(default = "default_category")]
    pub category: String,
    /// `builtin` / `iframe` / `data` / `placeholder`
    #[serde(default = "default_render_type")]
    pub render_type: String,
    /// iframe 地址或 widget-data 端点键
    #[serde(default)]
    pub render_target: Option<String>,
    #[serde(default = "default_size")]
    pub default_size: String,
    /// 允许尺寸；留空时取默认尺寸
    #[serde(default)]
    pub sizes: Vec<String>,
    #[serde(default)]
    pub perm_urn: Option<String>,
    #[serde(default)]
    pub sort_order: i32,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

fn default_category() -> String {
    "其它".to_string()
}
fn default_render_type() -> String {
    "placeholder".to_string()
}
fn default_size() -> String {
    "small".to_string()
}
fn default_enabled() -> bool {
    true
}

/// # 布局条目
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamLayoutItemDto {
    /// 定义来源，与 `UiamWidget` 的 source 对应
    pub source: String,
    pub code: String,
    pub size: String,
    /// 网格坐标，允许小数
    pub x: f64,
    pub y: f64,
}

/// # 保存默认/角色布局
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamWidgetLayoutSaveDto {
    /// `0` 表示默认布局；非 0 为 adm 角色 ID。
    /// 使用 U64 兼容前端字符串形式的雪花 ID，避免 JS Number 丢精度。
    pub role_id: U64,
    /// adm 角色名冗余，可为空
    #[serde(default)]
    pub role_name: Option<String>,
    pub name: String,
    pub items: Vec<UiamLayoutItemDto>,
    #[serde(default = "default_version")]
    pub version: i32,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub remark: Option<String>,
}

fn default_version() -> i32 {
    1
}
