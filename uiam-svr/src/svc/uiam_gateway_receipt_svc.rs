//! # 网关发布回执
//!
//! 发布接口只能保证「Consul KV 写成功」。至于三个副本里谁读到了、谁因为结构性
//! 变更在等重启、谁的新配置压根装不起来，发布接口一概不知道——于是「已发布」
//! 被当成「已生效」，直到有人发现新路由没通。
//!
//! 网关自己知道答案（它的 `/health` 就有），但运维端点在容器内 `0.0.0.0:9090`，
//! 没有 publish，管理面连不上。所以改成网关把结论**写回配置中心**：
//!
//! ```text
//! {namespace}/{group}/{consul_key}.applied/{instance}
//! ```
//!
//! 一副本一条（共用一条会被最后写的覆盖），每 15 秒重写一次作为心跳。
//! 管理面按前缀 `?recurse` 一次读全，再与线上版本的摘要比对。
//!
//! ## 为什么状态归类放在管理面
//!
//! 网关只上报**事实**（摘要、时间、状态短标识），不判断「这算不算生效」：
//! 判定要用到「本次发布是哪一份」这个只有管理面才有的信息。让网关去比，
//! 它就得知道发布版本号，那又多一条要同步的状态。
//!
//! ## 为什么不重试、不做后台轮询
//!
//! 这个接口是用户点开「生效情况」时才调的一次读，背后是一次 KV 前缀查询。
//! 做成后台定时刷新就得有生命周期管理、还要处理「网关卡住时任务堆积」，
//! 收益是把一次几十毫秒的读换成前端少点一下。前端按需刷新即可。

//! ## 比对的是「原文摘要」，不是「语义摘要」
//!
//! 网关上报的是它从配置中心读到的那串字节的 `sha256`，管理面比的是发布记录里
//! `content` 的 `sha256`（也就是 `uiam_gateway_release.checksum` 存的同一个值）。
//! 两边算的是同一串字节，因此跨版本、跨结构体定义都成立。
//!
//! **不要再改回「把发布记录解析成 `AppConfig` 再算摘要」**。那条路 2026-12-04 出过
//! 事故：网关给配置结构加了两个字段并重新部署，管理面的二进制还是旧结构体，摘要
//! 里凭空多了十几个键，于是每个副本都被判成「还在跑旧配置」——而它们跑的就是刚发
//! 的那一份。结构体漂移只表现为两个字符串不相等，与「真的没生效」长得一模一样。

use crate::kv::{KvError, get_consul_kv};
use crate::mo::uiam_gateway::Entity as GatewayEntity;
use crate::render::checksum;
use crate::svc::load_latest_release;
use robotech::dao::DaoError;
use robotech::db::get_db_conn;
use robotech::svc::SvcError;
use sea_orm::{ConnectionTrait, DbErr};
use serde::Deserialize;
use std::borrow::Cow;
use std::time::{SystemTime, UNIX_EPOCH};
use uiam_api::vo::{UiamGatewayReceiptVo, UiamGatewayReceiptsVo};

/// 回执超过这个年龄就认为副本可能已经不在了
///
/// 网关每 15 秒重写一次（`gatex` 的 `RECEIPT_INTERVAL`），取 3 个周期作为容忍：
/// 一次网络抖动、一次 Consul 慢响应不该被报成「副本没了」。
///
/// 这里是硬编码的：网关没把周期写进回执，多一个字段就多一份要对齐的契约，
/// 而这个值只在「明显过期了」时才起作用。网关改周期时必须同步改这里。
pub const STALE_AFTER_MS: u64 = 45_000;

/// 回执 key 的后缀（挂在 `{consul_key}` 后面）
const RECEIPT_KEY_SUFFIX: &str = ".applied";

/// # 网关写回来的回执原文
///
/// 与 `gatex` 的 `ReceiptReport` 逐字段对齐（kebab-case）。这里不复用 gatex 的
/// 结构体：那会把管理面的编译绑到网关的内部上报格式上，而回执只是一份跨进程
/// 契约，适合在接收侧独立定义一次，字段对不上时按「解析失败」处理而不是编译失败。
///
/// 只取用得上的字段。网关那边还有「语义摘要」之类的调试信息，管理面既然不用它
/// 判断任何事，就不要引进契约里——多一个字段就多一处要解释「这个值代表什么」。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "kebab-case")]
struct ReceiptPayload {
    instance: String,
    version: String,
    /// **正在服务**的那一份配置的原文摘要（`sha256`），比对就靠它
    ///
    /// 2.0.18 之前的网关没有这个字段，按 `None` 处理并明确告知无法核对。
    #[serde(default)]
    content_checksum: Option<String>,
    #[serde(default)]
    applied_at_ms: u64,
    #[serde(default)]
    reported_at_ms: u64,
    #[serde(default)]
    pending: bool,
    #[serde(default)]
    config_state: String,
    #[serde(default)]
    config_state_reason: Option<String>,
}

/// # 读一个网关实例的生效情况
///
/// ## 参数
/// - `gateway_id`：网关实例 id
///
/// ## 返回值
/// [`UiamGatewayReceiptsVo`]：线上版本 + 各副本回执 + 汇总结论
///
/// ## 错误
/// - 实例不存在：404
/// - Consul 读失败：500（`detail` 说明是读不到而不是没有）
///
/// ## 说明
/// 「一条回执都没有」不是错误：还没发布过、网关是老版本、网关连不上配置中心，
/// 都会是这个结果。区别写进 `warnings`，让用户知道该往哪儿看。
pub async fn receipts(gateway_id: u64) -> Result<UiamGatewayReceiptsVo, SvcError> {
    let db = get_db_conn()?;
    receipts_with_db(db.as_ref(), gateway_id).await
}

/// # 读一个网关实例的生效情况（指定连接）
///
/// 与 [`receipts`] 相同，连接由调用方给。
///
/// ## 过期回执直接丢掉
///
/// 回执 key 里带的是**容器 ID**（compose 的 `hostname` 是服务级的，三副本同名，
/// 只用它会有三个副本抢同一个 key）。容器 ID 每次重建都会变，所以每轮发布都会
/// 留下几条上一代副本的回执，它们再也不会更新。把它们算进结论，`summary` 就永久
/// 是 `partial`——功能在第二次发布之后等于失效。所以过期的一律丢弃，只报条数。
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
pub async fn receipts_with_db<C>(db: &C, gateway_id: u64) -> Result<UiamGatewayReceiptsVo, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let gateway_id_i64 = to_i64(gateway_id)?;
    let gateway = GatewayEntity::find_by_id(gateway_id_i64)
        .one(db)
        .await
        .map_err(db_err)?
        .ok_or_else(|| SvcError::NotFound(format!("网关实例#{gateway_id}不存在")))?;

    let latest = load_latest_release(db, gateway_id).await?;
    let release_version = latest.as_ref().map(|release| release.version);
    // 比对的必须是**原文摘要**，而且两边算的是同一串字节：发布记录里的
    // `checksum` 就是写进 KV 的那份 `content` 的 `sha256`（见 `render::checksum` 与
    // 发布前的自检），网关算的是它从 KV 读回来的同一个值。于是「是不是这一份」
    // 在跨版本、跨结构体定义时依然成立。
    //
    // **不要再把它换成「解析成 AppConfig 再算语义摘要」**：那要求两侧编译进去的
    // 结构体逐字段相同，一侧先发版就永久误判（2026-12-04 的事故，见模块文档）。
    let release_checksum = latest.as_ref().map(|release| release.checksum.clone());

    let kv = get_consul_kv().map_err(kv_err)?;
    let prefix = format!("{}{RECEIPT_KEY_SUFFIX}", gateway.consul_key);
    let items = kv.list_prefix(&prefix).await.map_err(kv_err)?;
    let full_prefix = kv.full_key(&prefix);

    // 配置中心里**现在**是哪一份：网关只可能加载它，所以「网关 vs 发布记录」
    // 对不上时，先看配置中心站在哪一边，才知道该等还是该重发。
    // 读不到不影响结论，只是少一种更具体的话术。
    let mut warnings = Vec::new();
    let kv_checksum = match kv.get(&gateway.consul_key).await {
        Ok(Some(read)) => Some(checksum(&read.content)),
        Ok(None) => {
            warnings.push(format!(
                "配置中心里没有 {}：网关要么没发布过，要么 key 被删了",
                gateway.consul_key
            ));
            None
        }
        Err(err) => {
            warnings.push(format!(
                "读 {} 失败，无法判断配置中心里是哪一版：{err}",
                gateway.consul_key
            ));
            None
        }
    };

    let now = now_ms();
    let mut instances = Vec::with_capacity(items.len());
    for item in &items {
        if !item.key.starts_with(&full_prefix) {
            // Consul 的前缀查询是字典序前缀，理论上可能带出 `xxx.applied2/...`
            // 这种邻居。不当回执处理，但要说出来——静默丢弃等于少了一个副本。
            warnings.push(format!("KV 里 {} 不是本次查询的回执，已忽略", item.key));
            continue;
        }
        match serde_json::from_str::<ReceiptPayload>(&item.content) {
            Ok(payload) => instances.push(classify(
                payload,
                release_checksum.as_deref(),
                kv_checksum.as_deref(),
                now,
            )),
            Err(err) => {
                // 老版本网关的字段名可能不同，或者有人手改了 KV。不当作错误，
                // 但要能在界面上看见「这条回执读不懂」，而不是凭空少一个副本。
                warnings.push(format!(
                    "回执 {} 解析失败（网关版本与管理面不匹配？）：{err}",
                    item.key
                ));
            }
        }
    }
    // 过期回执不进结论。副本的容器 ID 每次都变，所以每轮发布都会留下几条
    // 「上一代副本」的回执，它们再也不会更新。把死掉的一起算进 `partial`，
    // 结论就永久是「有副本没生效」——那等于让这个功能在第二次发布之后失效。
    let (mut instances, dead): (Vec<_>, Vec<_>) = instances
        .into_iter()
        .partition(|item| item.status != "stale");
    if !dead.is_empty() {
        warnings.push(format!(
            "{} 条回执已过期（上一代副本留下的），未计入结论",
            dead.len()
        ));
    }
    instances.sort_by(|left, right| left.instance.cmp(&right.instance));

    let summary = summarize(&instances);
    if instances.is_empty() {
        warnings.push(if dead.is_empty() {
            "还没收到任何回执：网关可能还没发布过、是 2.0.16 之前的版本（不写回执）、\
             或者连不上配置中心"
                .to_string()
        } else {
            "只有过期回执：网关进程可能刚重建、或者连不上配置中心".to_string()
        });
    }

    Ok(UiamGatewayReceiptsVo {
        gateway_id: gateway_id.into(),
        consul_key: full_prefix,
        release_version,
        release_checksum,
        summary: summary.to_string(),
        instances,
        warnings,
    })
}

/// # 把一条回执归类
///
/// ## 参数
/// - `payload`：网关写回来的原文
/// - `release_checksum`：最新那一版发布的**原文**摘要（没发布过时为 `None`）
/// - `kv_checksum`：配置中心里**现在**那一份的原文摘要（读不到时为 `None`）
/// - `now`：当前时间（Unix 毫秒）
///
/// ## 返回值
/// 带 `status` 与中文 `detail` 的一条回执
fn classify(
    payload: ReceiptPayload,
    release_checksum: Option<&str>,
    kv_checksum: Option<&str>,
    now: u64,
) -> UiamGatewayReceiptVo {
    // 上报时间比现在还晚说明两边时钟差得离谱，先按 0 年龄处理而不是回绕成天文数字
    let age_ms = now.saturating_sub(payload.reported_at_ms);
    let (status, detail) = match () {
        // 顺序很重要：先判「回执过期」，再看内容。一个已经没了的副本，
        // 它最后一次回执说自己 applied 也没有意义。
        () if age_ms > STALE_AFTER_MS => (
            "stale",
            format!(
                "回执已过期 {} 秒，副本可能已不在（或连不上配置中心）",
                age_ms / 1000
            ),
        ),
        () if payload.config_state == "load-failed" => (
            "load-failed",
            match payload.config_state_reason.as_deref() {
                Some(reason) => format!("新配置装不起来，仍在用旧配置：{reason}"),
                None => "新配置装不起来，仍在用旧配置".to_string(),
            },
        ),
        () if payload.pending || payload.config_state == "needs-restart" => (
            "pending",
            match payload.config_state_reason.as_deref() {
                Some(reason) => format!("已读到新配置，需要重启才生效：{reason}"),
                None => "已读到新配置，需要重启才生效".to_string(),
            },
        ),
        // 摘要比对放在最后：前面几种状态都与「发的是哪一份」无关
        () if release_checksum.is_none() => (
            "mismatched",
            "还没发布过任何版本，但收到了回执（历史遗留？）".to_string(),
        ),
        // 老网关（2.0.18 之前）上报的是结构体摘要，与发布记录的字节摘要不可比。
        // 明说「无法核对」，不要拿两个不可比的值比出「没生效」——那正是这个功能
        // 上一次失效的形态：界面上天天报没生效，实际每个副本跑的都是新版。
        () if payload.content_checksum.is_none() => (
            "mismatched",
            format!(
                "副本 {} 没上报配置原文摘要（网关版本早于 2.0.18），无法核对是不是这一份；\
                 把它重启到新版本后就能判断",
                payload.version
            ),
        ),
        () if payload.content_checksum.as_deref() == release_checksum => {
            ("applied", "正在服务的就是这次发布的这一份".to_string())
        }
        () => (
            "mismatched",
            match payload.content_checksum.as_deref() {
                Some(actual) => {
                    let base = format!(
                        "还在跑旧的配置（当前 {}，期望 {}）",
                        short(actual),
                        short(release_checksum.unwrap_or_default())
                    );
                    // 对不上的时候「等」和「重发」是两种完全不同的处置：
                    // 配置中心里就是旧的那版，等再久也不会自己变好。
                    match kv_checksum {
                        Some(kv) if kv == actual => {
                            format!("{base}：配置中心里也是这一版，重新发布一次就能推上去")
                        }
                        Some(kv) if Some(kv) == release_checksum => {
                            format!("{base}：配置中心已经是新版，网关还没轮询到")
                        }
                        Some(_) => {
                            format!("{base}：配置中心里又是另一版，可能刚被改过，等网关下一拍轮询")
                        }
                        None => format!("{base}，网关可能还没轮询到"),
                    }
                }
                // 上面已经拦掉 None，这里只是让 match 完整，不会走到
                None => "网关没上报配置原文摘要".to_string(),
            },
        ),
    };

    UiamGatewayReceiptVo {
        instance: payload.instance,
        version: payload.version,
        content_checksum: payload.content_checksum,
        applied_at_ms: payload.applied_at_ms,
        reported_at_ms: payload.reported_at_ms,
        age_ms,
        pending: payload.pending,
        config_state: payload.config_state,
        config_state_reason: payload.config_state_reason,
        status: status.to_string(),
        detail,
    }
}

/// # 汇总成一句结论
///
/// ## 参数
/// - `instances`：已归类好的回执
///
/// ## 返回值
/// `all` / `partial` / `none`
///
/// ## 说明
/// 全部 `applied` 才是 `all`。任何一条在等重启、装不起来、过期、跑旧配置，
/// 都只能是 `partial`——「两个副本生效、一个在等重启」如果报成成功，
/// 用户就不会去重启，而那一个副本会一直按旧路由服务。
fn summarize(instances: &[UiamGatewayReceiptVo]) -> &'static str {
    if instances.is_empty() {
        return "none";
    }
    if instances.iter().all(|item| item.status == "applied") {
        "all"
    } else {
        "partial"
    }
}

/// 摘要只显示前 8 位：完整 64 位十六进制在界面上没法读，比对时也用不上
fn short(checksum: &str) -> String {
    let head: String = checksum.chars().take(8).collect();
    if head.is_empty() {
        "（空）".to_string()
    } else {
        head
    }
}

/// 当前时间（Unix 毫秒）
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// # `u64` 转 `i64`
///
/// 雪花 ID 不会超出 `i64`，但数据库列是 `INT8`，越界时给一句人话而不是让
/// `as` 静默截断。
fn to_i64(id: u64) -> Result<i64, SvcError> {
    i64::try_from(id).map_err(|_| {
        SvcError::Validation(
            validator::ValidationError::new("id").with_message(Cow::Borrowed("ID 超出范围")),
        )
    })
}

/// 库错误统一成 svc 错误
fn db_err(err: DbErr) -> SvcError {
    SvcError::from(DaoError::parse_db_err(err))
}

/// # KV 错误转成 svc 错误
///
/// 读回执失败是**服务端故障**（Consul 不可达、ACL 拒绝、响应解析不了），
/// 不是「这个实例没有回执」。必须让它变成 500 并把原因带出去——如果降级成
/// 空列表，界面会显示「还没收到任何回执」，用户就去找网关的问题了。
fn kv_err(err: KvError) -> SvcError {
    SvcError::Runtime(anyhow::anyhow!("读网关回执失败：{err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(content_checksum: Option<&str>, reported_at_ms: u64) -> ReceiptPayload {
        ReceiptPayload {
            instance: "gatex-rs-svr01-7c9f4d".to_string(),
            version: "2.0.18".to_string(),
            content_checksum: content_checksum.map(str::to_string),
            applied_at_ms: 1_700_000_000_000,
            reported_at_ms,
            pending: false,
            config_state: "ok".to_string(),
            config_state_reason: None,
        }
    }

    #[test]
    fn 摘要一致就是已生效() {
        let now = 1_700_000_010_000;
        let item = classify(
            payload(Some("abcdef1234"), now),
            Some("abcdef1234"),
            None,
            now,
        );
        assert_eq!(item.status, "applied", "{}", item.detail);
        assert_eq!(item.age_ms, 0);
    }

    #[test]
    fn 摘要不一致说明还跑着旧的() {
        let now = 1_700_000_010_000;
        let item = classify(payload(Some("old11111"), now), Some("new22222"), None, now);
        assert_eq!(item.status, "mismatched");
        // 提示里要能看出「当前 / 期望」两个摘要，否则没法判断是哪一份
        assert!(
            item.detail.contains("old11111".get(..8).unwrap()),
            "{}",
            item.detail
        );
        assert!(
            item.detail.contains("new22222".get(..8).unwrap()),
            "{}",
            item.detail
        );
    }

    #[test]
    fn 读到没生效优先于摘要比对() {
        // needs-restart 时 loaded 是新摘要、applied 是旧摘要：这一条必须报
        // 「等重启」，否则用户会以为是网关没轮询到，白等
        let mut item = payload(Some("old11111"), 1_700_000_010_000);
        item.pending = true;
        item.config_state = "needs-restart".to_string();
        item.config_state_reason = Some("监听地址变化".to_string());
        let classified = classify(item, Some("new22222"), None, 1_700_000_010_000);
        assert_eq!(classified.status, "pending");
        assert!(
            classified.detail.contains("监听地址变化"),
            "{}",
            classified.detail
        );
    }

    #[test]
    fn 装不起来优先于等重启() {
        // 两个标记同时出现时以 load-failed 为准：它在等重启之外还说明配置是错的
        let mut item = payload(None, 1_700_000_010_000);
        item.pending = true;
        item.config_state = "load-failed".to_string();
        item.config_state_reason = Some("正则非法".to_string());
        let classified = classify(item, Some("new22222"), None, 1_700_000_010_000);
        assert_eq!(classified.status, "load-failed");
        assert!(
            classified.detail.contains("正则非法"),
            "{}",
            classified.detail
        );
    }

    #[test]
    fn 回执过期优先于一切() {
        // 副本已经没了，它最后一次说自己 applied 不代表现在还在服务
        let now = 1_700_000_100_000;
        let item = classify(
            payload(Some("abcdef1234"), now - STALE_AFTER_MS - 1),
            Some("abcdef1234"),
            None,
            now,
        );
        assert_eq!(item.status, "stale");
    }

    #[test]
    fn 刚好等于阈值不算过期() {
        let now = 1_700_000_100_000;
        let item = classify(
            payload(Some("abcdef1234"), now - STALE_AFTER_MS),
            Some("abcdef1234"),
            None,
            now,
        );
        assert_eq!(item.status, "applied");
    }

    #[test]
    fn 时钟快于服务端时不报天文数字的年龄() {
        // 网关时钟比管理面快几秒：saturing_sub 得到 0，不会回绕成 1.8e19
        let now = 1_700_000_000_000;
        let item = classify(
            payload(Some("abcdef1234"), now + 5_000),
            Some("abcdef1234"),
            None,
            now,
        );
        assert_eq!(item.age_ms, 0);
        assert_eq!(item.status, "applied");
    }

    #[test]
    fn 老网关没上报原文摘要时明说无法核对() {
        // 2.0.18 之前的网关只报结构体摘要。那个值与发布记录的字节摘要不可比，
        // 必须明说「无法核对」——不能拿两个不可比的值比出「没生效」，
        // 那正是这个功能上一次失效的形态：界面天天报没生效，实际跑的都是新版。
        let now = 1_700_000_010_000;
        let mut item = payload(None, now);
        item.version = "2.0.17".to_string();
        let classified = classify(item, Some("new22222"), None, now);
        assert_eq!(classified.status, "mismatched");
        assert!(
            classified.detail.contains("无法核对"),
            "{}",
            classified.detail
        );
        assert!(
            classified.detail.contains("2.0.17"),
            "要说清是哪个版本，用户才知道该升级哪一个：{}",
            classified.detail
        );
    }

    #[test]
    fn 配置中心里是旧版时说重新发布而不是再等等() {
        // 生产实测：KV 里留着一条早就从库里删掉的路由，网关忠实加载了它。
        // 这种情况下等多久都不会自己变好，必须告诉用户「重新发布一次」，
        // 否则他会一直以为是轮询延迟（这台其实一直在正常服务）
        let now = 1_700_000_010_000;
        let item = classify(
            payload(Some("old11111"), now),
            Some("new22222"),
            Some("old11111"),
            now,
        );
        assert_eq!(item.status, "mismatched");
        assert!(item.detail.contains("重新发布"), "{}", item.detail);
        assert!(!item.detail.contains("还没轮询到"), "{}", item.detail);
    }

    #[test]
    fn 配置中心已是新版时才说还没轮询到() {
        let now = 1_700_000_010_000;
        let item = classify(
            payload(Some("old11111"), now),
            Some("new22222"),
            Some("new22222"),
            now,
        );
        assert_eq!(item.status, "mismatched");
        assert!(item.detail.contains("还没轮询到"), "{}", item.detail);
    }

    #[test]
    fn 配置中心又是第三版时说可能刚被改过() {
        // 网关刚读完 KV 就有人又发布了一次：两边都不是「期望的那一份」，
        // 这时既不能说「网关没轮询」（KV 里已经是新的），也不能说「重发」
        let now = 1_700_000_010_000;
        let item = classify(
            payload(Some("old11111"), now),
            Some("new22222"),
            Some("mid33333"),
            now,
        );
        assert_eq!(item.status, "mismatched");
        assert!(item.detail.contains("刚被改过"), "{}", item.detail);
    }

    #[test]
    fn 全部生效才算_all() {
        let now = 1_700_000_010_000;
        let applied = classify(
            payload(Some("abcdef1234"), now),
            Some("abcdef1234"),
            None,
            now,
        );
        let mut pending_item = payload(Some("old11111"), now);
        pending_item.pending = true;
        let pending = classify(pending_item, Some("abcdef1234"), None, now);

        assert_eq!(summarize(&[]), "none");
        assert_eq!(summarize(std::slice::from_ref(&applied)), "all");
        // 两生效一等重启：必须报 partial，否则用户不会去重启那个副本
        assert_eq!(
            summarize(&[applied.clone(), applied.clone(), pending]),
            "partial"
        );
    }
}

#[cfg(test)]
mod stale_tests {
    use super::*;

    /// 造一条最简回执（只关心上报时间与状态）
    fn receipt(instance: &str, reported_at_ms: u64) -> ReceiptPayload {
        ReceiptPayload {
            instance: instance.to_string(),
            version: "2.0.18".to_string(),
            content_checksum: Some("aaaa".to_string()),
            applied_at_ms: reported_at_ms,
            reported_at_ms,
            pending: false,
            config_state: "ok".to_string(),
            config_state_reason: None,
        }
    }

    #[test]
    fn 过期回执不算进结论() {
        // 每轮发布都会留下上一代副本的回执。把它们算进 partial，
        // 结论就永久是「有副本没生效」，功能等于废掉
        let now = 10_000_000;
        let live = classify(receipt("a-1", now - 1_000), Some("aaaa"), None, now);
        let dead = classify(
            receipt("a-0", now - STALE_AFTER_MS - 1_000),
            Some("aaaa"),
            None,
            now,
        );
        assert_eq!(live.status, "applied");
        assert_eq!(dead.status, "stale");

        let (instances, dropped): (Vec<_>, Vec<_>) = [live, dead]
            .into_iter()
            .partition(|item| item.status != "stale");
        assert_eq!(instances.len(), 1);
        assert_eq!(dropped.len(), 1);
        assert_eq!(summarize(&instances), "all");
    }
}

#[cfg(test)]
mod checksum_tests {
    /// # 发布记录的摘要必须与网关上报的原文摘要同算法
    ///
    /// 这是整条回执链路上唯一的跨进程约定，而且它**错了不报错**：两侧算出的
    /// 字符串都「看起来像 sha256」，只是永远不相等，于是每个副本都被判成
    /// 「还在跑旧配置」。因此这里直接拿网关那边的实现比一遍，而不是各写一份
    /// 再靠人眼保证它们相同。
    ///
    /// 只在测试里引用 `gatex_svr`：生产代码不依赖网关的任何类型，网关改了配置
    /// 结构体不会影响管理面判定。
    #[test]
    fn 与网关的原文摘要逐字节一致() {
        for sample in [
            "",
            "a",
            "auto-options = true\n",
            "[auth]\ndefault-access-policy = \"public\"\n",
            "# 注释也算字节\nkey = \"中文\"\n",
        ] {
            assert_eq!(
                crate::render::checksum(sample),
                gatex_svr::config::content_checksum(sample),
                "同一串字节在两侧必须得到同一个摘要：{sample:?}"
            );
        }
    }

    #[test]
    fn 摘要就是_kv_里那串字节的摘要() {
        // 发布时 `uiam_gateway_release.checksum` 存的就是 `render::checksum(content)`，
        // KV 里写的也是同一个 `content`。所以网关读回来的字节算出的摘要能直接与
        // `release.checksum` 比。
        let content = "listeners = []\n";
        let digest = crate::render::checksum(content);
        // 已知答案：编码必须是「64 位小写十六进制、不带前缀」，网关那边同样如此
        assert_eq!(digest.len(), 64);
        assert!(digest.chars().all(|ch| ch.is_ascii_digit() || ch.is_ascii_lowercase()));
        // 字节不同就是不同：不做规范化，也不忽略末尾换行
        assert_ne!(crate::render::checksum("listeners = []"), digest);
    }
}
