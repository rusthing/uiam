//! `SeaORM` Entity for 桌面 widget 定义

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize, Default)]
#[sea_orm(table_name = "uiam_widget")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false, unique)]
    pub id: i64,
    /// 来源：`uiam` 内置，其余为应用编码
    pub source: String,
    /// 应用编码；`uiam` 来源为空
    pub app_code: Option<String>,
    /// 来源内唯一的组件编码
    pub widget_code: String,
    pub name: String,
    pub description: String,
    pub category: String,
    /// `builtin` / `iframe` / `data` / `placeholder`
    pub render_type: String,
    /// iframe 地址或 widget-data 端点键
    pub render_target: Option<String>,
    pub default_size: String,
    /// 逗号分隔的允许尺寸
    pub sizes: String,
    pub perm_urn: Option<String>,
    pub sort_order: i32,
    pub enabled: bool,
    pub remark: Option<String>,
    pub creater_id: i64,
    pub create_ms: i64,
    pub updater_id: i64,
    pub update_ms: i64,
}

impl ActiveModelBehavior for ActiveModel {}
