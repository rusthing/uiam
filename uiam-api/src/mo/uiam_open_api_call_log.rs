//! `SeaORM` Entity for open API call logs reported by gatex.

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize, Default)]
#[sea_orm(table_name = "uiam_open_api_call_log")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false, unique)]
    pub id: i64,
    /// 网关配置 data_id 去掉扩展名，如 `gatex-rs-svr`；弱引用，不建外键。
    pub gateway_code: String,
    pub auth_code: Option<String>,
    pub method: String,
    pub src_uri: String,
    pub dest_uri: Option<String>,
    pub result: i32,
    pub success: bool,
    pub http_status: Option<i32>,
    pub cost_ms: i32,
    pub request_id: Option<String>,
    pub msg: Option<String>,
    pub create_ms: i64,
}

impl ActiveModelBehavior for ActiveModel {}
