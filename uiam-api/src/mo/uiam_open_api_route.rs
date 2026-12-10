//! `SeaORM` Entity for standalone open API routes.

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize, Default)]
#[sea_orm(table_name = "uiam_open_api_route")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false, unique)]
    pub id: i64,
    pub gateway_id: i64,
    pub listener_id: i64,
    pub sort_order: i32,
    pub name: String,
    /// 调用方请求方法，如 POST。
    pub src_method: String,
    /// 调用方请求路径前缀，以 `/` 开头。
    pub src_uri: String,
    /// 上游主机，支持 `host:port`。
    pub dest_addr: String,
    pub dest_method: String,
    pub dest_uri: String,
    pub is_body: bool,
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
    #[sea_orm(
        belongs_to,
        from = "listener_id",
        to = "id",
        on_update = "Restrict",
        on_delete = "Cascade"
    )]
    pub uiam_gateway_listener: BelongsTo<super::uiam_gateway_listener::Entity>,
}

impl ActiveModelBehavior for ActiveModel {}
