use serde::Deserialize;
use utoipa::ToSchema;

/// # 发布请求
///
/// 两个开关都是「明确表态」用的，默认全 `false`——即：内容没变就不推、
/// 需要重启就不发。要突破这两条必须显式传参，不能靠前端「顺手带上」。
#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct UiamGatewayPublishDto {
    /// 内容与当前线上版本一致时也强制推送
    ///
    /// 默认 `false`：`checksum` 和最新一版已推送的记录相同就跳过，不产生新版本。
    /// 打开它的唯一理由是「KV 被人手工改过，我要按库里的配置重新盖回去」。
    pub force: bool,

    /// 已确认「本次发布会重启网关」
    ///
    /// 渲染结果与上一版存在结构性差异（监听地址、监听器增减、`pingora-conf` 等
    /// 只能在启动时生效的配置）时，不带这个标记会被拒绝——先预览、看明白
    /// 为什么要重启，再回来点确认。
    pub confirm_restart: bool,

    /// 已确认「KV 里有手工改动，本次按库里的配置覆盖」
    ///
    /// 服务端发布前会回读 Consul KV：若已有内容、且与数据库最新一版不一致，
    /// 默认**拒绝发布**（400），不会静默盖掉手工写入的配置。真要覆盖必须显式
    /// 带这个标记——先把 KV 改动同步回库、再走正常发布是更安全的做法。
    /// 与 `force` 是两件事：`force` 只决定「内容没变要不要重复推」。
    pub allow_kv_drift: bool,

    /// 发布备注（可选，最多 200 字）
    ///
    /// 记进发布记录，回看历史时不必只靠 diff 猜「这次改了什么」。
    /// 空白字符串按未填写处理。
    pub remark: Option<String>,
}

/// # 回滚请求
///
/// 回滚是把某条历史版本的 `content` **原样**再推一次，不重新渲染。
#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct UiamGatewayRollbackDto {
    /// 已确认「本次回滚会重启网关」
    ///
    /// 回滚版本与当前线上版本的监听配置不同时同样需要确认。判断不出来
    /// （历史内容读不懂）时不拦，只在结果里给告警——紧急回滚不该被卡住。
    pub confirm_restart: bool,
}

/// # 批量发布请求
///
/// 一次发布多个网关实例。语义是「**先全部预检，再逐个发布**」：预检阶段
/// 任何一条装不起来就整批不动手——否则会出现「前两个已经发出去了、第三个
/// 配置根本起不来」这种半成品状态，而 KV 没有事务可以回滚它。
#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct UiamGatewayPublishBatchDto {
    /// 要发布的网关实例 ID 列表
    ///
    /// 顺序即发布顺序。为空时只返回空结果，不报错——批量发布按钮在没勾选时
    /// 也不该变成一个「参数错误」弹窗。
    pub ids: Vec<robotech::api::U64>,

    /// 只预检，不写库、不推 KV
    ///
    /// 逐实例给出「会热更 / 会重启 / 本身就装不起来 / 已是最新」的结论。
    /// 界面上先点这个看一眼，确认没有意外再真发。
    pub dry_run: bool,

    /// 内容与线上版本一致时也强制推送
    pub force: bool,

    /// 已确认「本批发布允许重启网关」
    ///
    /// 只要有一个实例存在结构性变更，整批都需要这个标记：批量发布的场景下
    /// 逐个确认没有意义，用户是看着预检结果一次性确认的。
    pub confirm_restart: bool,

    /// 已确认「某些实例的 KV 有手工改动，本批按库里的配置覆盖」
    ///
    /// 批量预检会逐实例回读 KV 并与各自的最新发布记录比对；发现漂移时整批不发布，
    /// 除非显式带这个标记。与 `force` 无关。
    pub allow_kv_drift: bool,

    /// 本批发布的统一备注（可选，最多 200 字）
    ///
    /// 每个实例的发布记录都会写入同一条备注；要区分实例请在备注里自带前缀，
    /// 或逐台单独发布。
    pub remark: Option<String>,
}
