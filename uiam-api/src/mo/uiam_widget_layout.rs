//! `SeaORM` Entity for 默认与角色级桌面布局

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize, Default)]
#[sea_orm(table_name = "uiam_widget_layout")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false, unique)]
    pub id: i64,
    /// `0` = 默认布局；非 0 = adm 角色 ID
    pub role_id: i64,
    /// adm 角色名冗余，仅供配置页展示
    pub role_name: Option<String>,
    pub name: String,
    /// JSON 数组：`[{source,code,size,x,y}]`
    pub items: String,
    pub version: i32,
    pub enabled: bool,
    pub remark: Option<String>,
    pub creater_id: i64,
    pub create_ms: i64,
    pub updater_id: i64,
    pub update_ms: i64,
}

impl ActiveModelBehavior for ActiveModel {}
