use robotech::macros::crud_dto;

/// 旧开放 API 组织授权。
///
/// `private_key` 只写不回显：新增可空；修改时 `None` 表示保留原值，
/// 传空串表示清除（由服务层区分，避免编辑表单把已有私钥覆盖成空）。
#[crud_dto]
pub struct UiamOpenApiCredentialDto {
    /// 所属网关实例ID
    pub gateway_id: u64,
    /// 旧 ADM 组织ID，仅作弱引用
    pub org_id: Option<u64>,
    /// 授权编码 authCode
    /// @len 1..=50
    pub code: String,
    /// SM2 签名用户ID（旧 userId）
    /// @len 1..=100
    pub sign_user_id: String,
    /// 调用方公钥（Hex/Base64/Hex+Base64 SEC1）
    /// @len 1..=500
    pub public_key: String,
    /// 响应签名私钥；查询接口永不返回
    /// @len 0..=500
    pub private_key: Option<String>,
    /// 排序号；响应签名取最小的启用授权
    /// @range 0..=9999
    pub sort_order: i32,
    /// 启用（仅列表行内操作；新建使用数据库默认）
    #[db_default]
    pub enabled: bool,
    /// 重放防护开关（默认关闭，与旧行为一致）
    #[db_default]
    pub replay_protect: bool,
    /// 允许的请求时间偏差（毫秒）；0 表示不校验，新建使用数据库默认
    #[db_default]
    pub replay_window_ms: i32,
    /// 备注
    /// @len 0..=200
    pub remark: Option<String>,
}
