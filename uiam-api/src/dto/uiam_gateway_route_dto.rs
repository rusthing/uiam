use robotech::macros::crud_dto;

/// 桌面应用编码格式：小写字母、数字、连字符，1~50 字符。
/// 空值由 `Option` 语义处理；显式空白在渲染/导入时归一为未绑定。
pub fn is_valid_app_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 50
        && code
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// # 网关路由
///
/// 一条路由 = 一个匹配条件 + 一个转发目标。`sort_no` **顺序即语义**：
/// 同一个 listener 下前面的先匹配，改顺序就是改行为。
///
/// ## 四个 JSON 列
///
/// `matcher_json` / `to_json` / `log_json` / `filters_json` 分别对应 gatex 的
/// `RouteMatcherConfig`（5 种变体）/ `ToConfig`（N 种变体）/ `LogConfig` /
/// `ResponseFilterConfig`（含 redirect、htmlBase、htmlReplace）。
/// 变体太多，拆成列既写不完也跟不上上游，所以统一存 JSON 文本，
/// 由 svc 层做合法性校验。
#[crud_dto]
pub struct UiamGatewayRouteDto {
    /// 所属监听器ID
    pub listener_id: u64,
    /// 匹配顺序
    /// 顺序即语义，前面的先匹配；由服务端按监听器分组自动分配（新增取 max+1，修改忽略客户端值），
    /// 客户端只需在重排接口提交整组 id 顺序
    /// @range 0..=9999
    #[fill_by_svc]
    pub sort_no: i32,
    /// 名称
    /// 便于人看的名字，如「adm 后台接口」
    /// @len 1..=100
    pub name: String,
    /// 匹配条件（JSON 文本）
    /// 对应 RouteMatcherConfig
    pub matcher_json: String,
    /// 转发目标（JSON 文本）
    /// 对应 ToConfig
    pub to_json: String,
    /// 日志配置（JSON 文本）
    /// 对应 LogConfig，为空时用默认
    pub log_json: Option<String>,
    /// 响应过滤器（JSON 文本）
    /// 对应 ResponseFilterConfig，为空时不过滤
    pub filters_json: Option<String>,
    /// 上游超时覆盖（JSON 文本）
    ///
    /// 对应 gatex 的 `RouteTimeoutConfig`（`connect` / `total-connect` /
    /// `read` / `write` / `idle`，单位毫秒或 `1s` 这类时长串），空 =
    /// 五项全部用全局默认值。慢接口与普通 API 不该共用一套超时。
    pub timeout_json: Option<String>,
    /// 限流（JSON 文本）
    ///
    /// 对应 gatex 的 `RouteLimitConfig`（`qps` / `burst` / `per-user`），空 =
    /// 不限流。桶状态在网关进程内，所以是**每副本**近似限流：三副本合计约
    /// `3 × qps`。`per-user` 要求路由已开启认证，否则所有请求共用匿名桶。
    pub limit_json: Option<String>,
    /// 旧开放 API 协议（JSON 文本）
    ///
    /// 有值时渲染为 `access-policy = "api"`，并对应 gatex 的 `api` 段：
    /// `dest-method` / `dest-uri` / `is-body` / 旧脚本归档。
    /// 为空时仍按 `auth` 三态映射普通用户访问策略。
    pub api_json: Option<String>,
    /// 桌面应用认证绑定
    ///
    /// 稳定的应用编码，对应 adm 应用的 `code`；留空表示不绑定，路由保持原有行为。
    /// 只允许小写字母、数字和连字符，最长 50 个字符。
    /// @len 0..=50
    pub app_code: Option<String>,
    /// 跳过认证
    ///
    /// 对应 gatex 路由的 `auth`，三态：
    ///
    /// - `None`：随实例 `[auth] require-by-default`（默认不认证）
    /// - `Some(true)`：这条路由要认证，验签通过才转发并注入 `X-User-Id`
    /// - `Some(false)`：这条路由显式不认证（实例默认要求认证时用它开口子）
    ///
    /// 要求认证的路由仍可被网关 `[auth]` 的全局白名单豁免（登录、健康检查）；
    /// 实例没配公钥时，要求认证的路由会拿到 503 `auth_not_configured`。
    pub auth: Option<bool>,
    /// 身份模式
    ///
    /// 决定这条路由怎么处理身份头（`X-User-Id`），三档：
    ///
    /// - 空 / `inherit`：不写配置，随实例 `[auth] pass-identity-default`。
    ///   网关级默认打开透传时，等于「信任客户端自报」。
    /// - `passthrough`：显式保留客户端自带的 `X-User-Id`。**只给 Java 旧应用用**——
    ///   它们不会登录，靠前端自己把操作人塞进头里。渲染时会同时写 reason 与
    ///   到期时间，到期后网关自动恢复剥离。
    /// - `optional`：先剥掉客户端头，再尝试用 Bearer / Cookie 认登录身份；
    ///   认出来注入真实身份（并续期），认不出注入 `[auth] public-default-user-id`
    ///   的兜底账号。**给 Rust 新应用用**——同一条路由既要登录身份、又要匿名可用。
    ///
    /// 与 `auth = true`（要求认证）互斥：要求认证的路由本来就「必须登录」，
    /// 再挂兜底等于把它悄悄降级成 public。
    /// @len 0..=16
    pub identity_mode: Option<String>,
    /// 启用
    #[db_default]
    pub enabled: bool,
}
