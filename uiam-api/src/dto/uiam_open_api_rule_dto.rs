use robotech::macros::crud_dto;

/// 旧开放 API 资源限流规则。
#[crud_dto]
pub struct UiamOpenApiRuleDto {
    /// 所属网关实例ID
    pub gateway_id: u64,
    /// 关联授权ID；全局规则可为空
    pub credential_id: Option<u64>,
    /// 旧资源编码：authCode 或 METHOD:srcUri:authCode
    /// @len 1..=500
    pub resource_code: String,
    /// 范围：credential / route_credential / global
    /// @len 1..=20
    pub scope: String,
    /// route_credential 的源 HTTP 方法
    /// @len 0..=10
    pub method: Option<String>,
    /// route_credential 的源 URI 前缀
    /// @len 0..=300
    pub path: Option<String>,
    /// 窗口内允许次数
    /// @range 1..=1000000000
    pub quantity: i32,
    /// 窗口长度（秒）
    /// @range 1..=86400
    pub time_cycle: i32,
    /// 启用（仅列表行内操作；新建使用数据库默认）
    #[db_default]
    pub enabled: bool,
    /// 备注
    /// @len 0..=200
    pub remark: Option<String>,
}
