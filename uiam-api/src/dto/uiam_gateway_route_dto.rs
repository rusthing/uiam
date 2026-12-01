use robotech::macros::crud_dto;

/// # 网关路由
///
/// 一条路由 = 一个匹配条件 + 一个转发目标。`sort_no` **顺序即语义**：
/// 同一个 listener 下前面的先匹配，改顺序就是改行为。
///
/// ## 四个 JSON 列
///
/// `matcher_json` / `to_json` / `log_json` / `filters_json` 分别对应 gatex 的
/// `RouteMatcherConfig`（5 种变体）/ `ToConfig`（N 种变体）/ `LogConfig` /
/// `ResponseFilterConfig`（含 redirect、htmlBase、htmlReplace、loginSign）。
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
    /// 跳过认证
    ///
    /// 对应 gatex 路由的 `auth`。**默认 false：不认证。**
    ///
    /// 网关是通用网关，默认只转发；只有这条路由置 true 才验签、才注入
    /// `X-User-Id`。要求认证的路由仍可被网关 `[auth]` 的全局白名单豁免
    /// （登录接口、健康检查）。实例级 `[auth] enabled` 没开时，置 true 也
    /// 不会验签（网关会以 503 明确报配置矛盾）。
    #[db_default]
    pub auth: bool,
    /// 启用
    #[db_default]
    pub enabled: bool,
}
