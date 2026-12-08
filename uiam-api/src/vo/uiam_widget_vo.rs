//! # 桌面组件目录 VO
//!
//! 定义与生效布局都按 camelCase 下发，前端拿到即可直接渲染，不再依赖内置常量。

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// # 一条 widget 定义
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamWidgetVo {
    pub id: String,
    pub source: String,
    pub app_code: Option<String>,
    pub code: String,
    pub name: String,
    pub description: String,
    pub category: String,
    /// `builtin` / `iframe` / `data` / `placeholder`
    pub render_type: String,
    pub render_target: Option<String>,
    pub default_size: String,
    pub sizes: Vec<String>,
    pub sort_order: i32,
    pub enabled: bool,
}

impl UiamWidgetVo {
    /// # 把数据库定义转换成前端视图
    pub fn from_model(m: crate::mo::uiam_widget::Model) -> Self {
        Self {
            id: m.id.to_string(),
            source: m.source,
            app_code: m.app_code,
            code: m.widget_code,
            name: m.name,
            description: m.description,
            category: m.category,
            render_type: m.render_type,
            render_target: m.render_target,
            default_size: m.default_size,
            sizes: m
                .sizes
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect(),
            sort_order: m.sort_order,
            enabled: m.enabled,
        }
    }
}

/// # 布局中的一条
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamLayoutItemVo {
    pub source: String,
    pub code: String,
    pub size: String,
    pub x: f64,
    pub y: f64,
}

/// # 生效布局
///
/// `source` 取 `user` / `role` / `default`，前端据此决定「恢复默认」是否要删个人偏好。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamWidgetLayoutVo {
    pub source: String,
    pub role_id: String,
    pub role_name: Option<String>,
    pub name: String,
    pub version: i32,
    pub items: Vec<UiamLayoutItemVo>,
}
