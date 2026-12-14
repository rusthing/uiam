use robotech::macros::vo;

/// # 网关路由
#[vo]
pub struct UiamGatewayRouteVo {
    /// ID
    pub id: u64,
    /// 所属监听器ID
    pub listener_id: u64,
    /// 匹配顺序
    pub sort_no: i32,
    /// 名称
    pub name: String,
    /// 匹配条件（JSON 文本）
    pub matcher_json: String,
    /// 转发目标（JSON 文本）
    pub to_json: String,
    /// 日志配置（JSON 文本）
    pub log_json: Option<String>,
    /// 响应过滤器（JSON 文本）
    pub filters_json: Option<String>,
    /// 上游超时覆盖（JSON 文本）；None = 用全局默认值
    pub timeout_json: Option<String>,
    /// 限流（JSON 文本）；None = 不限流
    pub limit_json: Option<String>,
    /// 旧开放 API 协议（JSON 文本）；有值即 access-policy=api
    pub api_json: Option<String>,
    /// 桌面应用认证绑定的应用编码；None = 未绑定
    pub app_code: Option<String>,
    /// 身份模式：None/inherit = 随实例默认，passthrough = 透传客户端头，
    /// optional = 先认登录身份、认不出用兜底账号
    pub identity_mode: Option<String>,
    /// 是否要求认证；None = 随实例默认
    pub auth: Option<bool>,
    /// 启用
    pub enabled: bool,
    /// 创建者ID
    pub creater_id: u64,
    /// 创建时间戳
    pub create_ms: u64,
    /// 更新者ID
    pub updater_id: u64,
    /// 更新时间戳
    pub update_ms: u64,
}
