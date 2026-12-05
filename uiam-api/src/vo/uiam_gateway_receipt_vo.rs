use robotech::api::U64;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// # 一个网关副本的发布回执
///
/// 由网关自己写进配置中心（`{consul_key}.applied/{instance}`），管理面只读。
/// 它是「发布是否真的生效」的唯一可信来源：发布接口只能保证 KV 写成功，
/// 而网关可能还没轮询到、可能因为结构性变更在等重启、也可能新配置根本装不起来。
///
/// ## `status` 的取值
///
/// | 值 | 含义 | 该怎么处理 |
/// |---|---|---|
/// | `applied` | 正在服务的就是这次发的那一份 | 什么都不用做 |
/// | `pending` | 读到了新配置，但因为结构性变更在等重启 | 计划内 `docker service update --force` |
/// | `load-failed` | 新配置装不起来（正则非法、负载均衡器不存在…） | 修配置重新发布 |
/// | `mismatched` | 还在跑旧配置，且没读到新的（轮询没到 / 网关连不上配置中心） | 看 `configState` 与网关日志 |
/// | `stale` | 回执太旧，副本可能已经没了 | 查副本是否存活 |
/// | `unknown` | 回执内容解析不了（版本不匹配） | 看网关版本 |
///
/// `detail` 永远是这一行的中文解释，前端直接显示它，不必自己翻译。
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamGatewayReceiptVo {
    /// 副本标识（网关容器的主机名）
    pub instance: String,
    /// 网关版本（回执里自报的，不是管理面猜的）
    pub version: String,
    /// **正在服务**的那一份配置的**原文**摘要（`sha256`，与发布记录的 `checksum` 同源）
    ///
    /// 它与 [`UiamGatewayReceiptsVo::release_checksum`] 直接可比：相等就是「这一份」。
    /// 不再暴露网关内部的「语义摘要」——那个值依赖两侧编译进去的配置结构体逐字段
    /// 相同，跨版本不可比，放在这里只会让人误以为是同一把尺子。
    pub content_checksum: Option<String>,
    /// 当前配置生效时间（Unix 毫秒）
    pub applied_at_ms: u64,
    /// 回执上报时间（Unix 毫秒）
    pub reported_at_ms: u64,
    /// 回执年龄（毫秒）= 现在 − 上报时间，由服务端算
    ///
    /// 让前端拿年龄而不是自己减：两边时钟不一致时，前端减出来的可能是负数，
    /// 显示成「-3 秒前」。
    pub age_ms: u64,
    /// 是否有配置读到但没生效
    pub pending: bool,
    /// 网关自报的配置状态：`ok` / `needs-restart` / `load-failed`
    pub config_state: String,
    /// 状态原因（`ok` 时为 `None`）
    pub config_state_reason: Option<String>,
    /// 归类后的状态，见结构体注释里的表
    pub status: String,
    /// 一句话解释（中文，可直接显示）
    pub detail: String,
}

/// # 一个网关实例的整体生效情况
///
/// 一次发布对应多个副本，每个副本各写一条回执。这里把它们汇总成一句结论，
/// 回答「这次发布到底生效了没有」。
///
/// ## `summary` 的取值
///
/// | 值 | 含义 |
/// |---|---|
/// | `all` | 收到的每条回执都在服务这一版 |
/// | `partial` | 有的生效了，有的在等重启 / 装不起来 / 没收到 |
/// | `none` | 一条回执都没收到：还没发布过、网关是旧版本、或网关连不上配置中心 |
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UiamGatewayReceiptsVo {
    /// 网关实例ID
    pub gateway_id: U64,
    /// 完整 KV key（含环境前缀），回执挂在 `{它}.applied/` 下
    pub consul_key: String,
    /// 线上版本号；从没发布过时为 `None`
    pub release_version: Option<i32>,
    /// 线上版本的**原文**摘要（`sha256(渲染出的 TOML)`，与 KV 里那串字节一致）
    ///
    /// 比对回执就靠它。注意它是字节摘要，不是「解析后结构体的摘要」：
    /// 后者要求两侧的配置结构体定义完全一致，网关加一个字段就会永久误判
    /// 「没生效」。
    pub release_checksum: Option<String>,
    /// 汇总结论：`all` / `partial` / `none`
    pub summary: String,
    /// 各副本回执（按实例名排序）
    pub instances: Vec<UiamGatewayReceiptVo>,
    /// 值得提醒但不算失败的情况
    ///
    /// 例如「一条回执都没有，网关可能是 2.0.16 之前的版本」——这不是故障，
    /// 但不说出来，用户会以为「生效情况」永远是空的。
    pub warnings: Vec<String>,
}
