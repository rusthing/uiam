//! `SeaORM` Entity for old open API flow rules.

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize, Default)]
#[sea_orm(table_name = "uiam_open_api_rule")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false, unique)]
    pub id: i64,
    pub gateway_id: i64,
    pub credential_id: Option<i64>,
    pub resource_code: String,
    /// credential / route_credential / global
    pub scope: String,
    pub method: Option<String>,
    pub path: Option<String>,
    pub quantity: i32,
    pub time_cycle: i32,
    pub enabled: bool,
    pub remark: Option<String>,
    pub creater_id: i64,
    pub create_ms: i64,
    pub updater_id: i64,
    pub update_ms: i64,
    #[sea_orm(
        belongs_to,
        from = "gateway_id",
        to = "id",
        on_update = "Restrict",
        on_delete = "Restrict"
    )]
    pub uiam_gateway: BelongsTo<super::uiam_gateway::Entity>,
    // credential_id 可空；SeaORM 的 belongs_to 要求 from 列非空，
    // 因此这里只保留原始列，需要授权信息时按 ID 查询。
}

impl ActiveModelBehavior for ActiveModel {}
