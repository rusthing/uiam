use robotech::api::U64;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// # 发布结果
///
/// 一次发布（或回滚）的完整结论。前端拿它就能把「发了没发、发的是哪一版、
/// 要不要重启、有没有隐患」全部说清楚，不需要再查一次列表。
///
/// ## `pushed` 与 `skipped` 是两件事
///
/// - `skipped = true`：内容与当前线上版本逐字节相同，**没有**产生新版本，
///   也没有写 KV。此时 `release_id` / `version` 是那个「已经在线上」的版本。
/// - `pushed = false` 且 `skipped = false`：不该出现——落库后推送失败会直接报错，
///   不会返回成功结果。真出现了说明回填失败，看 `warnings`。
///
/// ## 发布 ≠ 生效
///
/// `pushed = true` 只代表 Consul KV 写成功。网关进程什么时候读到、要不要重启，
/// 由 `structuralChange` 和网关自身的热更新机制决定。
///
/// 想知道**到底生效了没有**，调 `GET /uiam/gateway/receipts/{id}`：网关会把
/// 「正在服务哪一份配置」写回配置中心，那个接口读回来与 `checksum` 比对。
/// 发布响应里不带它，是因为生效可能永远等不到（配置写错要人改、结构性变更
/// 要人等窗口重启），把等待挂在发布请求上只会让一次 HTTP 请求阻塞几十秒
/// 然后给出一个仍然不确定的结论。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamGatewayPublishVo {
    /// 网关实例ID
    pub gateway_id: U64,
    /// 发布记录ID
    ///
    /// `skipped = true` 时是「线上正在跑的那一版」的记录 ID。
    pub release_id: U64,
    /// 版本号
    pub version: i32,
    /// 本次内容的摘要（`sha256` 十六进制）
    pub checksum: String,
    /// 是否真的写了 Consul KV
    pub pushed: bool,
    /// 内容与线上版本一致，已跳过
    pub skipped: bool,
    /// 实际写入的 Consul KV key
    ///
    /// **含环境前缀的完整 key**（如 `dev/gatex-rs-svr.toml`），不是库里存的
    /// `consul_key`。前端要核对「配到哪个键上了」时，用这个值直接去 Consul 里查。
    pub consul_key: String,
    /// Consul 返回的 `ModifyIndex`
    ///
    /// 没写 KV、或写后回读失败时为空。可以拿它跟网关侧读到的索引对比，
    /// 确认新配置已被感知。
    ///
    /// ## 为什么是回读来的
    ///
    /// Consul 的 KV PUT **不返回** `X-Consul-Index`，只有 GET 才有。所以发布
    /// 在写完之后会回读一次：既取到这个索引，也顺便确认「读回来的就是刚写的
    /// 那份内容」——不一致会在 `warnings` 里说出来。
    pub modify_index: Option<u64>,
    /// 结构性变更说明；`Some` 表示要重启网关才生效
    pub structural_change: Option<String>,
    /// 可发布但值得提醒的问题
    ///
    /// 包括渲染期告警（停用记录被跳过、`extra_toml` 被忽略的键、TCP 匹配器无效…）、
    /// KV 现状与数据库不一致、以及「已推送但回填失败」。
    pub warnings: Vec<String>,
}

/// # 批量发布里单个实例的结论
///
/// `status` 是**机器可读**的枚举（前端按它上颜色），`message` 是给人看的一句话。
/// 两者不重复：同一个 `status` 在不同原因下要说不同的话（「装不起来」的原因
/// 有几十种），所以正文必须是独立字段。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamGatewayBatchItemVo {
    /// 网关实例ID
    pub gateway_id: U64,
    /// 实例名（`uiam_gateway.name`），前端直接显示
    pub name: String,
    /// Consul key（裸 key，不含环境前缀）
    pub consul_key: String,
    /// 本次这个实例的结论
    ///
    /// - `published`：写进去了，产生新版本
    /// - `skipped`：内容与线上一致，没动
    /// - `would-publish`：预检结论——会发布
    /// - `would-restart`：预检结论——有结构性变更，要确认后才发
    /// - `up-to-date`：预检结论——内容已经是线上的那一份
    /// - `failed`：预检或发布失败，看 `message`
    pub status: String,
    /// 新版本号；预检或跳过时为空
    pub version: Option<i32>,
    /// 内容摘要
    pub checksum: Option<String>,
    /// 一句话说明（失败原因 / 跳过原因 / 结构变更说明）
    pub message: String,
}

/// # 批量发布结果
///
/// 逐实例结论 + 汇总计数。**没有整体成功/失败**：批量发布是「尽力而为」，
/// 一个失败不影响其他实例（KV 无事务），所以结论必须落到每一条上，
/// 由前端逐条展示，而不是给一个 boolean 让用户猜是哪台出了问题。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamGatewayBatchPublishVo {
    /// 是否只是预检（没有写库、没有写 KV）
    pub dry_run: bool,
    /// 逐实例结论，顺序与请求里的 `ids` 一致
    pub items: Vec<UiamGatewayBatchItemVo>,
    /// 真发出去了几个（`status = published`）
    pub published: u32,
    /// 因内容一致被跳过几个
    pub skipped: u32,
    /// 失败几个
    pub failed: u32,
    /// 整批层面的告警（例如「预检有一项失败，整批未动手」）
    pub warnings: Vec<String>,
}
