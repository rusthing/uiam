//! `SeaORM` Entity for old open API credentials.

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize, Default)]
#[sea_orm(table_name = "uiam_open_api_credential")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false, unique)]
    pub id: i64,
    pub gateway_id: i64,
    /// 旧 ADM 组织 ID 仅作弱引用，不建外键。
    pub org_id: Option<i64>,
    pub code: String,
    pub sign_user_id: String,
    pub public_key: String,
    /// 私钥只写不回显；VO 不映射这一列。
    pub private_key: Option<String>,
    pub sort_order: i32,
    pub enabled: bool,
    /// 重放防护开关；默认关闭，与旧行为一致。
    pub replay_protect: bool,
    /// 允许的 `requestTime` 偏差窗口（毫秒）；0 表示不校验。
    pub replay_window_ms: i32,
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
}

impl ActiveModelBehavior for ActiveModel {}
