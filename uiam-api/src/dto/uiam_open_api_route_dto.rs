use robotech::macros::crud_dto;

/// 独立维护的开放 API 路由（对齐旧 `ADM_API_ROUTE`）。
///
/// 渲染时会合成一条 `access-policy = "api"` 的网关路由：
/// `src_method + src_uri` 变匹配条件，`dest_*` 与 `is_body` 变协议配置。
#[crud_dto]
pub struct UiamOpenApiRouteDto {
    /// 所属网关实例ID
    pub gateway_id: u64,
    /// 所属监听器ID
    /// @values
    pub listener_id: u64,
    /// 同监听器内的顺序；新增取 max+1，修改忽略客户端值
    /// @range 0..=9999
    #[fill_by_svc]
    pub sort_order: i32,
    /// 名称
    /// @len 1..=50
    pub name: String,
    /// 调用方请求方法，如 POST
    /// @len 1..=10
    pub src_method: String,
    /// 调用方请求的精确路径，以 / 开头
    /// @len 1..=300
    pub src_uri: String,
    /// 上游主机，支持 host:port
    /// @len 1..=100
    pub dest_addr: String,
    /// 上游方法
    /// @len 1..=10
    pub dest_method: String,
    /// 上游精确路径，以 / 开头，可带固定 query
    /// @len 1..=300
    pub dest_uri: String,
    /// true：业务 JSON 放 body；false：一级字段逐项放 query
    pub is_body: bool,
    /// 启用
    #[db_default]
    pub enabled: bool,
    /// 备注
    /// @len 0..=200
    pub remark: Option<String>,
}
