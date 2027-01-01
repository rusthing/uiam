//! # 网关发布（渲染 / 发布 / 回滚）
//!
//! 这里的函数**不是** `#[svc]` 生成的 CRUD，而是跨表的编排：要读整棵子树、
//! 要拿上一版发布记录做比对、还要写 Consul KV。放在单独文件里是为了让
//! 「通用增删改查」和「一次发布动作」在代码上就是两件事。
//!
//! ## 三个能力
//!
//! | 能力 | 入口 | 是否写库 | 是否写 KV |
//! |---|---|---|---|
//! | [`render_preview`] 渲染预览 | `GET /uiam/gateway/render-preview/{id}` | 否 | 否 |
//! | [`publish`] 发布 | `POST /uiam/gateway/publish/{id}` | 是（新增版本） | 是 |
//! | [`rollback`] 回滚 | `POST /uiam/gateway/rollback/{id}` | 是（新增版本） | 是 |
//! | [`publish_batch`] 批量发布 | `POST /uiam/gateway/publish-batch` | 视预检结果 | 视预检结果 |
//!
//! ## 批量发布的顺序（与单实例不同）
//!
//! 批量是「**先全部预检，再逐个发布**」：预检阶段任何一条装不起来，整批都不动手。
//! 单实例发布可以「试一次，失败就报错」，因为失败的代价只是这一台没发；
//! 批量则会出现「前两台已经发出去了、第三台根本起不来」的半成品状态，而 KV
//! 没有事务能把它回滚掉。所以宁可一次都不发。
//!
//! 预检全过之后，逐个发布**互不影响**：某一个推送失败不会中断后面的。这时候
//! 停下只会让「剩下的实例仍是旧配置」更难收拾，逐条报结果更好办。
//!
//! 预览和发布用的是**同一个** [`crate::render::render`]，所以预览看到的 TOML
//! 与发布写进 `release.content` 的逐字节相同。不存在「预览通过了、发布却不一样」。
//!
//! ## 一次发布的顺序（顺序本身就是设计）
//!
//! 1. 读整棵子树 → 渲染 → 自检 → 试装配 → 与上一版做结构比对
//! 2. 内容没变且已推送 → 直接返回「已跳过」，**不产生新版本**
//! 3. 有结构性变更但没确认 → 拒绝，让用户先看明白为什么要重启
//! 4. KV 里有一份不是本系统发出去的内容 → 拒绝，先同步回库或显式确认覆盖
//! 5. 分配版本号 → 落库（`pushed = false`）
//! 6. PUT Consul KV
//! 7. 回填 `pushed = true` / `pushed_ms`
//!
//! 第 5 步在第 6 步之前，是刻意的：**先落库再推送**，推失败了库里留下一条
//! 「未推送」的记录，能看见「这一版生成过、但没发出去」。反过来先推后落库，
//! 推成功而落库失败的话，KV 里有一份没有任何记录对应的配置——那才是真的失控。
//!
//! 第 7 步失败不会把整个发布判失败：KV 已经写成功了，配置就是生效了，
//! 这时候报错等于让用户以为没发出去、再点一次。所以降级为告警。
//!
//! ## 回滚为什么不重新渲染
//!
//! 渲染依赖的配置行（listener / route / balancer）在两次发布之间可能已经改过。
//! 重渲染得到的是「现在的配置」，不是「当初发出去的那一份」——那不叫回滚，
//! 叫重新发布。真正的回滚是把历史 `content` 原样 PUT 一次。
//!
//! 回滚**会**产生一条新版本（版本号继续递增，内容取自历史版本），而不是把
//! 指针拨回去：历史必须只增，「当前线上是哪一版」才永远等于「版本号最大的
//! 那一版」。否则回滚到 v2 之后 v3 还挂着，谁也不知道现在跑的是哪个。
//!
//! ### 回滚只改 KV，不改库里的配置行
//!
//! 这是最容易踩的一条：回滚把 v2 的内容推到线上，但 `listener` / `route` 表
//! 还是「改坏之后」的样子。所以**下一次发布会把库里现在的配置重新推上去**，
//! 等于撤销这次回滚。想让回滚成为永久状态，必须同时把配置行改回旧值
//! （或反过来，把「回滚」理解成「临时救火」）。
//!
//! 回滚结果里会带一条告警说明这件事，免得有人半夜回滚完、第二天随手发一次
//! 又炸回去。

use crate::dao::UiamGatewayReleaseDao;
use crate::kv::get_consul_kv;
use crate::mo::uiam_gateway::Entity as GatewayEntity;
use crate::mo::uiam_gateway_balancer::Entity as BalancerEntity;
use crate::mo::uiam_gateway_listener::Entity as ListenerEntity;
use crate::mo::uiam_gateway_release::ActiveModel as ReleaseActiveModel;
use crate::mo::uiam_gateway_release::Entity as ReleaseEntity;
use crate::mo::uiam_gateway_release::Model as ReleaseModel;
use crate::mo::uiam_gateway_route::Entity as RouteEntity;
use crate::mo::uiam_open_api_credential::Entity as OpenApiCredentialEntity;
use crate::mo::uiam_open_api_route::Entity as OpenApiRouteEntity;
use crate::mo::uiam_open_api_rule::Entity as OpenApiRuleEntity;
use crate::render::{PreviousRelease, RenderInput, RenderedConfig, checksum, render};
use robotech::api::U64;
use robotech::dao::DaoError;
use robotech::db::get_db_conn;
use robotech::svc::SvcError;
use sea_orm::{
    ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter, QueryOrder, QuerySelect, Set,
};
use std::borrow::Cow;
use tracing::{error, warn};
use uiam_api::vo::{
    UiamGatewayBalancerVo, UiamGatewayBatchItemVo, UiamGatewayBatchPublishVo,
    UiamGatewayListenerVo, UiamGatewayPublishVo, UiamGatewayRenderPreviewVo, UiamGatewayRouteVo,
    UiamGatewayVo,
};

/// # 发布选项
///
/// 两个开关对应两个「不表态就不做」的动作：内容没变不重复推、要重启不静默发。
/// `remark` 是可选的发布备注，写进 `release.remark`。
#[derive(Debug, Clone)]
pub struct PublishOptions {
    /// 操作者 ID（来自 `X-User-Id`），记进 `release.creater_id`
    pub operator_id: u64,
    /// 内容与线上版本一致时也强制推送
    pub force: bool,
    /// 已确认本次发布允许重启网关
    pub confirm_restart: bool,
    /// 已确认 KV 有手工改动、按库里的配置覆盖（默认拒绝）
    pub allow_kv_drift: bool,
    /// 发布备注（可选，服务端会 trim 并限制 200 字）
    pub remark: Option<String>,
}

/// # 批量发布选项
#[derive(Debug, Clone, Default)]
pub struct BatchPublishOptions {
    /// 操作者 ID，记进每个实例的发布记录
    pub operator_id: u64,
    /// 要发布的实例 ID，顺序即发布顺序
    pub ids: Vec<u64>,
    /// 只预检：不写库、不写 KV
    pub dry_run: bool,
    /// 内容没变也强制推送
    pub force: bool,
    /// 已确认本批允许重启
    pub confirm_restart: bool,
    /// 已确认某些实例的 KV 有手工改动、按库里的配置覆盖（默认拒绝）
    pub allow_kv_drift: bool,
    /// 本批统一的发布备注（写进每个实例的发布记录）
    pub remark: Option<String>,
}

/// # 回滚选项
#[derive(Debug, Clone)]
pub struct RollbackOptions {
    /// 操作者 ID，记进新版本记录的 `creater_id`
    pub operator_id: u64,
    /// 已确认本次回滚允许重启网关
    pub confirm_restart: bool,
}

/// # 渲染预览
///
/// 读整棵子树 → 渲染 → 自检 → 试装配 → 与上一版发布记录做结构比对。
/// **不写库、不推 KV**，可反复调用。
///
/// ## 参数
/// - `id`：网关实例 id
///
/// ## 返回值
/// [`UiamGatewayRenderPreviewVo`]：TOML 全文、摘要、各类计数、结构变更说明、告警
///
/// ## 错误
/// - 实例不存在：`SvcError::NotFound`
/// - 渲染失败：库里的 JSON 列坏了 / `extra_toml` 语法错 / 配置装不起来，
///   错误信息已经是给用户看的那句话
pub async fn render_preview(id: u64) -> Result<UiamGatewayRenderPreviewVo, SvcError> {
    let db = get_db_conn()?;
    render_preview_with_db(db.as_ref(), id).await
}

/// # 渲染预览（指定连接）
///
/// 与 [`render_preview`] 相同，只是把连接显式传进来，便于测试注入事务。
///
/// ## 参数
/// - `db`：数据库连接
/// - `id`：网关实例 id
///
/// ## 返回值
/// 同 [`render_preview`]
pub async fn render_preview_with_db<C>(
    db: &C,
    id: u64,
) -> Result<UiamGatewayRenderPreviewVo, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let input = load_render_input(db, id).await?;
    let previous = load_previous_release(db, id).await?;

    let rendered = render(&input, previous.as_ref()).map_err(render_err)?;
    validate_published_app_bindings(&input).await.map_err(binding_err)?;

    Ok(to_preview(id, rendered))
}

/// # 发布
///
/// 渲染当前库里的配置并推到 Consul KV，产生一个新版本。
///
/// ## 参数
/// - `gateway_id`：网关实例 id
/// - `options`：操作者、是否强制推送、是否已确认重启
///
/// ## 返回值
/// [`UiamGatewayPublishVo`]：版本号、摘要、是否真的推了、`ModifyIndex`、
/// 结构变更说明、告警
///
/// ## 错误
/// - 实例不存在：404
/// - 配置装不起来 / 有结构变更但没确认 / 版本号被并发占用：400，`msg` 就是原因
/// - Consul 写失败：500，`detail` 里带「发布记录已生成」和失败原因
pub async fn publish(
    gateway_id: u64,
    options: PublishOptions,
) -> Result<UiamGatewayPublishVo, SvcError> {
    let db = get_db_conn()?;
    publish_with_db(db.as_ref(), gateway_id, options).await
}

/// # 发布（指定连接）
///
/// 与 [`publish`] 相同，连接由调用方给。
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
/// - `options`：发布选项
///
/// ## 返回值
/// 同 [`publish`]
pub async fn publish_with_db<C>(
    db: &C,
    gateway_id: u64,
    options: PublishOptions,
) -> Result<UiamGatewayPublishVo, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let input = load_render_input(db, gateway_id).await?;
    let latest = load_latest_release(db, gateway_id).await?;
    // 漂移判定要跟「线上基线」比，而基线未必就是最新一条记录：上一次推送成功、
    // 但回填 pushed 失败时，KV 里是最新版本而库里那条还是 unpushed。
    let pushed_baseline = load_latest_pushed_release(db, gateway_id).await?;
    let previous = latest.as_ref().map(to_previous);
    let rendered = render(&input, previous.as_ref()).map_err(render_err)?;
    validate_published_app_bindings(&input).await.map_err(binding_err)?;
    let remark = normalize_remark(options.remark.as_deref())?;

    // 先看一眼 KV 里现在到底是什么。这次读取同时服务两件事：
    // 「要不要跳过」和「要不要提醒用户 KV 和库不一致」，所以只读一次。
    let kv_state = read_kv(&input.gateway.consul_key).await;
    let mut warnings = rendered.warnings.clone();

    // ---- 一、内容没变 + 上一版推过 + KV 里就是这一份：不产生新版本 ----
    if let Some(latest) = latest.as_ref() {
        let unchanged = latest.checksum == rendered.checksum && latest.pushed;
        // 只信数据库的 `pushed` 是不够的：KV 里的 key 可能被删了、Consul 可能
        // 换了一套、也可能有人手工改过。这时候「跳过」等于让线上继续跑旧内容，
        // 而管理面还以为自己已经发过了。所以必须确认 KV 里真是这一份。
        let kv_same = matches!(
            &kv_state,
            KvState::Present { content, .. } if checksum(content) == rendered.checksum
        );
        if unchanged && kv_same && !options.force {
            return Ok(UiamGatewayPublishVo {
                gateway_id: U64(gateway_id),
                release_id: U64(latest.id as u64),
                version: latest.version,
                checksum: rendered.checksum,
                pushed: false,
                skipped: true,
                consul_key: resolve_consul_key(&input.gateway.consul_key),
                modify_index: None,
                structural_change: rendered.structural_change,
                warnings,
            });
        }
    }

    // ---- 二、结构性变更必须显式确认 ----
    ensure_restart_confirmed(
        rendered.structural_change.as_deref(),
        options.confirm_restart,
    )?;

    // ---- 三、KV 有手工内容就硬拦，除非显式确认覆盖 ----
    // 「只告警不拦」在这里等价于「没人看」：发布是拿库覆盖线上，盖掉手工配置
    // 不会有任何报错，等发现时已经找不回来了。信息不足（读不到 / key 不存在）
    // 仍只提示——那两种情况本来就没有东西可被盖掉。
    let drift = classify_kv_drift(
        &kv_state,
        &resolve_consul_key(&input.gateway.consul_key),
        latest.as_ref(),
        pushed_baseline.as_ref(),
    );
    if let Some(note) = drift.notice() {
        warnings.push(note);
    }
    if let Some(reason) = drift.rejection()
        && !options.allow_kv_drift
    {
        return Err(SvcError::Validation(
            validator::ValidationError::new("allowKvDrift").with_message(Cow::Owned(reason)),
        ));
    }
    if drift.rejection().is_some() {
        warnings.push("已显式确认覆盖手工改动的 KV；建议把改动同步回数据库".to_string());
    }

    // ---- 四到六、落库 → 推送 → 回填 ----
    let outcome = create_and_push(
        db,
        gateway_id,
        &input.gateway.consul_key,
        &rendered.toml,
        &rendered.checksum,
        options.operator_id,
        remark.as_deref(),
        &mut warnings,
    )
    .await?;

    Ok(UiamGatewayPublishVo {
        gateway_id: U64(gateway_id),
        release_id: U64(outcome.release_id),
        version: outcome.version,
        checksum: rendered.checksum,
        pushed: true,
        skipped: false,
        consul_key: outcome.consul_key,
        modify_index: outcome.modify_index,
        structural_change: rendered.structural_change,
        warnings,
    })
}

/// # 批量发布
///
/// 先对每个实例做预检（渲染 + 自检 + 试装配 + 与线上版本比对），预检全过之后
/// 逐个真发。**预检有一项失败就整批不动手**，详见模块文档。
///
/// ## 参数
/// - `options`：实例 ID 列表、是否预检、是否强制推送、是否已确认重启
///
/// ## 返回值
/// [`UiamGatewayBatchPublishVo`]：逐实例结论 + 汇总计数。批量发布没有
/// 「整体成功/失败」——它本来就是尽力而为，结论必须落到每一条上。
///
/// ## 错误
/// - 数据库不可用：500
/// - 有空实例列表之外的参数问题：不报错，返回带 `warnings` 的空结果
/// - 需要重启但没确认：400，消息里列出是哪几个实例
pub async fn publish_batch(
    options: BatchPublishOptions,
) -> Result<UiamGatewayBatchPublishVo, SvcError> {
    let db = get_db_conn()?;
    publish_batch_with_db(db.as_ref(), options).await
}

/// # 批量发布（指定连接）
///
/// 与 [`publish_batch`] 相同，连接由调用方给。
///
/// ## 参数
/// - `db`：数据库连接
/// - `options`：批量发布选项
///
/// ## 返回值
/// 同 [`publish_batch`]
pub async fn publish_batch_with_db<C>(
    db: &C,
    options: BatchPublishOptions,
) -> Result<UiamGatewayBatchPublishVo, SvcError>
where
    C: ConnectionTrait + Sync,
{
    if options.ids.is_empty() {
        return Ok(UiamGatewayBatchPublishVo {
            dry_run: options.dry_run,
            items: Vec::new(),
            published: 0,
            skipped: 0,
            failed: 0,
            warnings: vec!["没有选中任何网关实例".to_string()],
        });
    }

    let remark = normalize_remark(options.remark.as_deref())?;

    // ---- 一、逐个预检。预检只读，可以放心把每一个都跑一遍 ----
    let mut plans = Vec::with_capacity(options.ids.len());
    for gateway_id in &options.ids {
        plans.push(preflight(db, *gateway_id, options.force, options.allow_kv_drift).await);
    }

    let failed_plans: Vec<&GatewayPlan> =
        plans.iter().filter(|plan| plan.action.is_err()).collect();

    // ---- 二、预检未过：整批不动手（预检模式则如实汇报） ----
    if !failed_plans.is_empty() && !options.dry_run {
        let items = plans
            .iter()
            .map(|plan| match &plan.action {
                Err(reason) => plan.failed_item(reason.clone()),
                Ok(_) => plan.failed_item(format!(
                    "本批有 {} 个实例预检未通过，整批未发布（否则会留下半成品状态）",
                    failed_plans.len()
                )),
            })
            .collect::<Vec<_>>();
        let mut warnings: Vec<String> = failed_plans
            .iter()
            .map(|plan| format!("{}：{}", plan.name, plan.reason()))
            .collect();
        warnings.push(
            "预检未通过时整批不发布。修掉上面的问题再试——KV 没有事务，发出去了就撤不回".to_string(),
        );
        return Ok(UiamGatewayBatchPublishVo {
            dry_run: false,
            items,
            published: 0,
            skipped: 0,
            failed: failed_plans.len() as u32,
            warnings,
        });
    }

    // ---- 三、需要重启但没确认：整批拒绝 ----
    // 与单实例一致：先看明白为什么要重启，再回来点确认。批量场景下不能逐个确认，
    // 所以必须一次性把「哪几个要重启」全告诉用户。
    let restarting: Vec<&GatewayPlan> = plans
        .iter()
        .filter(|plan| matches!(&plan.action, Ok(action) if action.structural_change.is_some()))
        .collect();
    if !options.dry_run && !options.confirm_restart && !restarting.is_empty() {
        let names: Vec<String> = restarting
            .iter()
            .map(|plan| format!("{}（{}）", plan.name, plan.reason()))
            .collect();
        return Err(SvcError::Validation(
            validator::ValidationError::new("confirmRestart").with_message(Cow::Owned(format!(
                "{} 个实例需要重启网关才能生效：{}；确认后带上 confirmRestart 重试",
                restarting.len(),
                names.join("、")
            ))),
        ));
    }

    // ---- 四、预检模式：把「会发生什么」逐条说清 ----
    if options.dry_run {
        let items = plans
            .iter()
            .map(GatewayPlan::dry_run_item)
            .collect::<Vec<_>>();
        return Ok(UiamGatewayBatchPublishVo {
            dry_run: true,
            items,
            published: 0,
            skipped: 0,
            failed: failed_plans.len() as u32,
            warnings: if failed_plans.is_empty() {
                Vec::new()
            } else {
                vec![format!(
                    "{} 个实例预检未通过，整批发布会被拒绝",
                    failed_plans.len()
                )]
            },
        });
    }

    // ---- 五、逐个发布：一个失败不影响后面的 ----
    let mut items = Vec::with_capacity(plans.len());
    let (mut published, mut skipped, mut failed) = (0u32, 0u32, 0u32);
    let mut warnings = Vec::new();
    for plan in &plans {
        // 预检已保证这里是 Ok；再兜一次是因为「预检通过、发布时才变」在并发
        // 编辑下并非不可能（有人在这中间改了配置行）
        let action = match &plan.action {
            Ok(action) => action,
            Err(reason) => {
                failed += 1;
                items.push(plan.failed_item(reason.clone()));
                continue;
            }
        };
        // 内容与线上一致：不发，但仍然占一个位置，用户能看到「这台没动」
        if action.up_to_date && !options.force {
            skipped += 1;
            items.push(UiamGatewayBatchItemVo {
                gateway_id: U64(plan.gateway_id),
                name: plan.name.clone(),
                consul_key: plan.consul_key.clone(),
                status: "skipped".to_string(),
                version: action.online_version,
                checksum: Some(action.checksum.clone()),
                message: match action.online_version {
                    Some(version) => format!("内容与线上版本 v{version} 一致，未推送"),
                    None => "内容与线上版本一致，未推送".to_string(),
                },
            });
            continue;
        }
        match publish_with_db(
            db,
            plan.gateway_id,
            PublishOptions {
                operator_id: options.operator_id,
                force: options.force,
                confirm_restart: options.confirm_restart,
                allow_kv_drift: options.allow_kv_drift,
                remark: remark.clone(),
            },
        )
        .await
        {
            Ok(result) => {
                if result.skipped {
                    skipped += 1;
                } else {
                    published += 1;
                }
                if !result.warnings.is_empty() {
                    warnings.extend(
                        result
                            .warnings
                            .iter()
                            .map(|note| format!("{}：{note}", plan.name)),
                    );
                }
                items.push(UiamGatewayBatchItemVo {
                    gateway_id: U64(plan.gateway_id),
                    name: plan.name.clone(),
                    consul_key: result.consul_key,
                    status: if result.skipped {
                        "skipped"
                    } else {
                        "published"
                    }
                    .to_string(),
                    version: Some(result.version),
                    checksum: Some(result.checksum),
                    message: if result.skipped {
                        format!("内容与线上版本 v{} 一致，未推送", result.version)
                    } else {
                        format!("已发布 v{}", result.version)
                    },
                });
            }
            Err(err) => {
                failed += 1;
                items.push(UiamGatewayBatchItemVo {
                    gateway_id: U64(plan.gateway_id),
                    name: plan.name.clone(),
                    consul_key: plan.consul_key.clone(),
                    status: "failed".to_string(),
                    version: None,
                    checksum: Some(action.checksum.clone()),
                    message: format!("推送失败：{err}"),
                });
            }
        }
    }

    if failed > 0 {
        warnings.push(format!(
            "{failed} 个实例没有发布成功，它们仍在跑旧配置；单独重发这几个即可，已成功的不用再发"
        ));
    }
    Ok(UiamGatewayBatchPublishVo {
        dry_run: false,
        items,
        published,
        skipped,
        failed,
        warnings,
    })
}

/// # 一个实例的预检结论
///
/// 预检是纯读操作：渲染 + 自检 + 试装配 + 与线上版本比对。批量发布先把它
/// 全部跑一遍，是为了在动手写 KV 之前就知道「有没有哪一台根本装不起来」。
struct GatewayPlan {
    /// 实例 ID
    gateway_id: u64,
    /// 实例名（给人看，失败信息里必须有名字，否则一堆雪花 ID 没法读）
    name: String,
    /// 裸 `consul_key`
    consul_key: String,
    /// 预检结论；`Err` 是「装不起来」的原因
    action: Result<PlannedAction, String>,
}

/// 预检通过时的行动方案
struct PlannedAction {
    /// 渲染出的摘要
    checksum: String,
    /// 结构性变更说明；`Some` 表示要重启才生效
    structural_change: Option<String>,
    /// 内容与线上版本是否一致（一致就不用发）
    up_to_date: bool,
    /// 内容一致时，线上正在跑的版本号
    online_version: Option<i32>,
}

impl GatewayPlan {
    /// 失败项的展示
    fn failed_item(&self, reason: String) -> UiamGatewayBatchItemVo {
        UiamGatewayBatchItemVo {
            gateway_id: U64(self.gateway_id),
            name: self.name.clone(),
            consul_key: self.consul_key.clone(),
            status: "failed".to_string(),
            version: None,
            checksum: None,
            message: reason,
        }
    }

    /// 一句话摘要（结构变更 / 失败原因）
    fn reason(&self) -> String {
        match &self.action {
            Err(reason) => reason.clone(),
            Ok(action) => action
                .structural_change
                .clone()
                .unwrap_or_else(|| "无需重启".to_string()),
        }
    }

    /// 预检模式下这一项会怎样
    fn dry_run_item(&self) -> UiamGatewayBatchItemVo {
        match &self.action {
            Err(reason) => self.failed_item(reason.clone()),
            Ok(action) => {
                let (status, message) = if action.up_to_date {
                    (
                        "up-to-date",
                        match action.online_version {
                            Some(version) => format!("内容与线上版本 v{version} 一致，无需发布"),
                            None => "内容与线上版本一致，无需发布".to_string(),
                        },
                    )
                } else if let Some(change) = &action.structural_change {
                    ("would-restart", format!("发布后会要求重启：{change}"))
                } else {
                    ("would-publish", "发布后网关会就地热更新".to_string())
                };
                UiamGatewayBatchItemVo {
                    gateway_id: U64(self.gateway_id),
                    name: self.name.clone(),
                    consul_key: self.consul_key.clone(),
                    status: status.to_string(),
                    version: action.online_version,
                    checksum: Some(action.checksum.clone()),
                    message,
                }
            }
        }
    }
}

/// # 单个实例的预检
///
/// 与 [`publish_with_db`] 的前半段完全一致（同一套 `render` / `read_kv` /
/// 摘要比对），差别只在于**不写库、不写 KV**。两处共用同一批辅助函数而不是
/// 各写一套：预检说「会热更」而发布真的热更了，是这套代码唯一的价值。
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
/// - `force`：强制推送（预检里表现为「不算已是最新」）
async fn preflight<C>(db: &C, gateway_id: u64, force: bool, allow_kv_drift: bool) -> GatewayPlan
where
    C: ConnectionTrait + Sync,
{
    let input = match load_render_input(db, gateway_id).await {
        Ok(input) => input,
        Err(err) => {
            return GatewayPlan {
                gateway_id,
                // 连实例都读不到时只能用 ID 当名字
                name: format!("#{gateway_id}"),
                consul_key: String::new(),
                action: Err(format!("读取配置失败：{err}")),
            };
        }
    };
    let name = input.gateway.name.clone();
    let consul_key = input.gateway.consul_key.clone();

    let latest = match load_latest_release(db, gateway_id).await {
        Ok(latest) => latest,
        Err(err) => {
            return GatewayPlan {
                gateway_id,
                name,
                consul_key,
                action: Err(format!("读取发布记录失败：{err}")),
            };
        }
    };
    let pushed_baseline = match load_latest_pushed_release(db, gateway_id).await {
        Ok(baseline) => baseline,
        Err(err) => {
            return GatewayPlan {
                gateway_id,
                name,
                consul_key,
                action: Err(format!("读取线上基线失败：{err}")),
            };
        }
    };
    let previous = latest.as_ref().map(to_previous);
    let rendered = match render(&input, previous.as_ref()) {
        Ok(rendered) => rendered,
        Err(err) => {
            return GatewayPlan {
                gateway_id,
                name,
                consul_key,
                action: Err(format!("配置装不起来：{err}")),
            };
        }
    };

    if let Err(reason) = validate_published_app_bindings(&input).await {
        return GatewayPlan {
            gateway_id,
            name,
            consul_key,
            action: Err(reason),
        };
    }

    // 预检阶段就回读 KV：批量是「先全部预检，再逐个发」。如果漂移留到逐个发布
    // 时才被 publish_with_db 发现，就会出现「前几台发完了、最后一台拒绝」——
    // 正是批量设计要避免的半成品状态。
    let kv_state = read_kv(&consul_key).await;
    let drift = classify_kv_drift(
        &kv_state,
        &resolve_consul_key(&consul_key),
        latest.as_ref(),
        pushed_baseline.as_ref(),
    );
    if let Some(reason) = drift.rejection()
        && !allow_kv_drift
    {
        return GatewayPlan {
            gateway_id,
            name,
            consul_key,
            action: Err(reason),
        };
    }

    // 与发布阶段同一套「要不要跳过」判定，包含回读 KV 确认线上真是这一份
    let mut up_to_date = false;
    let mut online_version = None;
    if let Some(latest) = latest.as_ref()
        && latest.checksum == rendered.checksum
        && latest.pushed
    {
        let kv_same = matches!(
            &kv_state,
            KvState::Present { content, .. } if checksum(content) == rendered.checksum
        );
        if kv_same && !force {
            up_to_date = true;
            online_version = Some(latest.version);
        }
    }

    GatewayPlan {
        gateway_id,
        name,
        consul_key,
        action: Ok(PlannedAction {
            checksum: rendered.checksum,
            structural_change: rendered.structural_change,
            up_to_date,
            online_version,
        }),
    }
}

/// # 回滚到指定版本
///
/// 把历史版本的 `content` 原样再推一次，**不重新渲染**，并产生一条新版本记录。
///
/// ## 参数
/// - `release_id`：要回到的那条发布记录 id
/// - `options`：操作者、是否已确认重启
///
/// ## 返回值
/// [`UiamGatewayPublishVo`]：新版本号、摘要、`ModifyIndex`、告警
///
/// ## 错误
/// - 发布记录不存在：404
/// - 该记录所属实例不存在：404
/// - 有结构变更但没确认：400
/// - Consul 写失败：500
///
/// ## 回滚不改库里的配置行
///
/// 只把历史 `content` 推回 KV。`listener` / `route` / `balancer` 表维持原样，
/// 所以下次发布会把库里现在的配置重新推上去——等于撤销这次回滚。
/// 结果里的 `warnings` 会说明这一点。
///
/// ## 为什么新版本号是「最大 +1」而不是「回到原来的号」
///
/// 历史必须只增。「当前线上是哪一版」这条信息，唯一的可信来源就是
/// 「版本号最大的那一版」——如果回滚是把 v2 重新标成当前、而 v3 还留着，
/// 那这条规则就不成立了，得再引入一个 `is_current` 字段去维护，而它一定会漂。
pub async fn rollback(
    release_id: u64,
    options: RollbackOptions,
) -> Result<UiamGatewayPublishVo, SvcError> {
    let db = get_db_conn()?;
    rollback_with_db(db.as_ref(), release_id, options).await
}

/// # 回滚（指定连接）
///
/// 与 [`rollback`] 相同，连接由调用方给。
///
/// ## 参数
/// - `db`：数据库连接
/// - `release_id`：目标发布记录 id
/// - `options`：回滚选项
///
/// ## 返回值
/// 同 [`rollback`]
pub async fn rollback_with_db<C>(
    db: &C,
    release_id: u64,
    options: RollbackOptions,
) -> Result<UiamGatewayPublishVo, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let target = ReleaseEntity::find_by_id(to_i64(release_id)?)
        .one(db)
        .await
        .map_err(db_err)?
        .ok_or_else(|| SvcError::NotFound(format!("发布记录#{release_id}不存在")))?;

    let gateway_id = target.gateway_id as u64;
    let gateway = GatewayEntity::find_by_id(target.gateway_id)
        .one(db)
        .await
        .map_err(db_err)?
        .ok_or_else(|| SvcError::NotFound(format!("网关实例#{gateway_id}不存在")))?;

    let latest = load_latest_release(db, gateway_id).await?;
    let mut warnings = Vec::new();
    let kv_state = read_kv(&gateway.consul_key).await;

    // ---- 一、目标内容已经在 KV 里了就别再发一遍 ----
    //
    // 同样不能只信数据库：库里说「已推送」而 KV 里没有，正是最该重推的场景
    // （有人手工删了 key，或者换了 Consul）。
    if let Some(latest) = latest.as_ref() {
        let kv_same = matches!(
            &kv_state,
            KvState::Present { content, .. } if checksum(content) == target.checksum
        );
        if latest.checksum == target.checksum && latest.pushed && kv_same {
            return Ok(UiamGatewayPublishVo {
                gateway_id: U64(gateway_id),
                release_id: U64(latest.id as u64),
                version: latest.version,
                checksum: target.checksum,
                pushed: false,
                skipped: true,
                consul_key: resolve_consul_key(&gateway.consul_key),
                modify_index: None,
                structural_change: None,
                warnings,
            });
        }
    }

    if let Some(note) = drift_note(
        &kv_state,
        &resolve_consul_key(&gateway.consul_key),
        latest.as_ref(),
    ) {
        warnings.push(note);
    }

    // ---- 二、判断这次回滚要不要重启 ----
    //
    // 回滚不做完整渲染（那会把「历史内容」换成「现在渲染出来的内容」），
    // 但结构比对仍然要做：从 v5 回到 v2，监听地址很可能不一样，网关得重启。
    // 这里只解析、只比对，**不重新生成**。
    let structural = compare_structural(&target, latest.as_ref(), &mut warnings);
    ensure_restart_confirmed(structural.as_deref(), options.confirm_restart)?;

    // ---- 三、摘要以内容为准 ----
    //
    // 正常流程里 `checksum` 就是 `sha256(content)`，两者必然一致。但历史数据
    // 可能来自手工补录或早期实现，摘要对不上时不能拿错的摘要去比「内容变没变」，
    // 所以以内容重算为准，并把差异说出来。
    let actual = checksum(&target.content);
    if actual != target.checksum {
        warnings.push(format!(
            "发布记录#{} 存的摘要与内容不一致（记录 {}…，实际 {}…），已按内容重算",
            target.id,
            &target.checksum[..target.checksum.len().min(12)],
            &actual[..12]
        ));
    }

    // 回滚只改 KV。库里的配置行还是「回滚前」的样子，下次发布会把它们再推一遍，
    // 等于撤销这次回滚。这句话必须说出来，否则半夜回滚完、第二天随手发一次又炸。
    if let Some(latest) = latest.as_ref() {
        if latest.checksum != target.checksum {
            warnings.push(format!(
                "回滚只改 Consul KV，不改库里的监听器/路由/负载均衡器配置——\
                 下次发布会把库里现在的配置（v{}）重新推上去，等于撤销这次回滚",
                latest.version
            ));
        }
    }

    // 回滚的「备注」不能靠人填：历史里必须一眼看出这是一次回滚，而不是一次新的发布。
    let rollback_remark = format!("回滚自 v{}", target.version);

    let outcome = create_and_push(
        db,
        gateway_id,
        &gateway.consul_key,
        &target.content,
        &actual,
        options.operator_id,
        Some(&rollback_remark),
        &mut warnings,
    )
    .await?;

    Ok(UiamGatewayPublishVo {
        gateway_id: U64(gateway_id),
        release_id: U64(outcome.release_id),
        version: outcome.version,
        checksum: actual,
        pushed: true,
        skipped: false,
        consul_key: outcome.consul_key,
        modify_index: outcome.modify_index,
        structural_change: structural,
        warnings,
    })
}

/// # 读一个实例的整棵子树
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
///
/// ## 返回值
/// [`RenderInput`]：实例 + 监听器 + 路由 + 负载均衡器
///
/// ## 错误
/// 实例不存在时返回 `SvcError::NotFound`；监听器/路由/负载均衡器查询失败时返回库错误
///
/// ## 说明
/// 路由**按实例一次性读全**（`listener_id IN (...)`），不做 N+1：一个实例通常
/// 几个监听器、几十条路由，逐监听器查库会让预览接口的耗时随监听器数量线性增长。
pub async fn load_render_input<C>(db: &C, gateway_id: u64) -> Result<RenderInput, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let gateway_id_i64 = to_i64(gateway_id)?;

    let gateway = GatewayEntity::find_by_id(gateway_id_i64)
        .one(db)
        .await
        .map_err(db_err)?
        .ok_or_else(|| SvcError::NotFound(format!("网关实例#{gateway_id}不存在")))?;

    let listeners = ListenerEntity::find()
        .filter(crate::mo::uiam_gateway_listener::Column::GatewayId.eq(gateway_id_i64))
        .order_by_asc(crate::mo::uiam_gateway_listener::Column::SortNo)
        .order_by_asc(crate::mo::uiam_gateway_listener::Column::Id)
        .all(db)
        .await
        .map_err(db_err)?;

    let listener_ids: Vec<i64> = listeners.iter().map(|l| l.id).collect();
    let routes = if listener_ids.is_empty() {
        // 没有监听器时不要发 `IN ()` —— 某些后端会直接语法错误
        Vec::new()
    } else {
        RouteEntity::find()
            .filter(crate::mo::uiam_gateway_route::Column::ListenerId.is_in(listener_ids))
            .order_by_asc(crate::mo::uiam_gateway_route::Column::SortNo)
            .order_by_asc(crate::mo::uiam_gateway_route::Column::Id)
            .all(db)
            .await
            .map_err(db_err)?
    };

    let balancers = BalancerEntity::find()
        .filter(crate::mo::uiam_gateway_balancer::Column::GatewayId.eq(gateway_id_i64))
        .order_by_asc(crate::mo::uiam_gateway_balancer::Column::Name)
        .all(db)
        .await
        .map_err(db_err)?;

    let api_routes = OpenApiRouteEntity::find()
        .filter(crate::mo::uiam_open_api_route::Column::GatewayId.eq(gateway_id_i64))
        .order_by_asc(crate::mo::uiam_open_api_route::Column::ListenerId)
        .order_by_asc(crate::mo::uiam_open_api_route::Column::SortOrder)
        .order_by_asc(crate::mo::uiam_open_api_route::Column::Id)
        .all(db)
        .await
        .map_err(db_err)?;

    let credentials = OpenApiCredentialEntity::find()
        .filter(crate::mo::uiam_open_api_credential::Column::GatewayId.eq(gateway_id_i64))
        .order_by_asc(crate::mo::uiam_open_api_credential::Column::SortOrder)
        .order_by_asc(crate::mo::uiam_open_api_credential::Column::Code)
        .all(db)
        .await
        .map_err(db_err)?;
    let flow_rules = OpenApiRuleEntity::find()
        .filter(crate::mo::uiam_open_api_rule::Column::GatewayId.eq(gateway_id_i64))
        .order_by_asc(crate::mo::uiam_open_api_rule::Column::Id)
        .all(db)
        .await
        .map_err(db_err)?;
    let (nats_url, nats_user, nats_password) = crate::nats_call_log::gatex_nats_params();
    let open_api = gatex_svr::config::OpenApiConfig {
        credentials: credentials
            .into_iter()
            .map(|item| gatex_svr::config::OpenApiCredentialConfig {
                code: item.code,
                user_id: item.sign_user_id,
                public_key: item.public_key,
                private_key: item.private_key,
                sort_order: item.sort_order,
                enabled: item.enabled,
                // 重放防护按授权粒度下发；老数据是 false / 0，等价于旧行为。
                replay_protect: item.replay_protect,
                replay_window_ms: item.replay_window_ms as i64,
            })
            .collect(),
        flow_rules: flow_rules
            .into_iter()
            .map(|item| gatex_svr::config::OpenApiFlowRuleConfig {
                id: item.id as u64,
                resource_code: item.resource_code,
                quantity: item.quantity.max(0) as u32,
                time_cycle: item.time_cycle.max(0) as u64,
                enabled: item.enabled,
            })
            .collect(),
        // 生产 NATS 开了鉴权；gatex 的调用日志连接参数随配置一起下发。
        nats_url: if nats_url.trim().is_empty() {
            "nats://nats:4222".to_string()
        } else {
            nats_url
        },
        nats_user,
        nats_password,
        call_log_subject: "uiam.openapi.calllog".to_string(),
        // `OpenApiConfig` 的 `Default` 把 bool 落成 false；直接 `..Default` 会让
        // 每份发布出去的配置都带 `call-log-enabled = false`，调用日志全部静默丢弃。
        // 实例级 `open_api_json` 里显式写 false 仍然优先（它才是渲染的底）。
        call_log_enabled: true,
        ..Default::default()
    };

    Ok(RenderInput {
        gateway: UiamGatewayVo::from(gateway),
        listeners: listeners
            .into_iter()
            .map(UiamGatewayListenerVo::from)
            .collect(),
        routes: routes.into_iter().map(UiamGatewayRouteVo::from).collect(),
        api_routes: api_routes
            .into_iter()
            .map(uiam_api::vo::UiamOpenApiRouteVo::from)
            .collect(),
        balancers: balancers
            .into_iter()
            .map(UiamGatewayBalancerVo::from)
            .collect(),
        // 即使子表为空也给 Some：确保导入/接管后，JSON 全局参数不会被
        // extra_toml 中旧的 credentials/flow-rules 覆盖。
        open_api: Some(open_api),
    })
}

/// # 取该实例版本号最大的一版发布记录
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
///
/// ## 返回值
/// 最新一版（含 `content` / `checksum` / `pushed`）；从没发布过时返回 `None`
///
/// ## 说明
/// 返回完整 `Model` 而不是精简结构：发布要用 `checksum` 判断「内容变没变」、
/// 用 `pushed` 判断「上一版到底发出去没有」，这两条都不能靠 `content` 现算。
pub async fn load_latest_release<C>(
    db: &C,
    gateway_id: u64,
) -> Result<Option<ReleaseModel>, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let gateway_id_i64 = to_i64(gateway_id)?;

    ReleaseEntity::find()
        .filter(crate::mo::uiam_gateway_release::Column::GatewayId.eq(gateway_id_i64))
        .order_by_desc(crate::mo::uiam_gateway_release::Column::Version)
        .limit(1)
        .one(db)
        .await
        .map_err(db_err)
}

/// # 线上基线：版本号最大的那条「已推送」发布记录
///
/// 漂移判定不能用「最新一条记录」当唯一基准。上一次 PUT 成功、回填 `pushed`
/// 失败时，库里最新那条还是 `pushed = false`，而 KV 里已经是它的内容；
/// 反过来，正常改了库里的配置、还没发布时，KV 也仍然是上一版的内容。
/// 这两种都不是「有人手工改了 KV」，拿最新记录硬比会误伤。
// 与同文件其余查询函数同一个既有告警：SvcError 的 Err 变体过大（rustc 1.98 新 lint），
// 这里不单独引入 Box 破坏调用侧的一致性
#[allow(clippy::result_large_err)]
pub async fn load_latest_pushed_release<C>(
    db: &C,
    gateway_id: u64,
) -> Result<Option<ReleaseModel>, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let gateway_id_i64 = to_i64(gateway_id)?;

    ReleaseEntity::find()
        .filter(crate::mo::uiam_gateway_release::Column::GatewayId.eq(gateway_id_i64))
        .filter(crate::mo::uiam_gateway_release::Column::Pushed.eq(true))
        .order_by_desc(crate::mo::uiam_gateway_release::Column::Version)
        .limit(1)
        .one(db)
        .await
        .map_err(db_err)
}

/// # 取该实例的上一版发布记录
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
///
/// ## 返回值
/// 最新一版发布记录；从没发布过时返回 `None`（此时不做结构比对——
/// 首版必然要重启，调用方按「首次发布」处理即可）
pub async fn load_previous_release<C>(
    db: &C,
    gateway_id: u64,
) -> Result<Option<PreviousRelease>, SvcError>
where
    C: ConnectionTrait + Sync,
{
    Ok(load_latest_release(db, gateway_id)
        .await?
        .as_ref()
        .map(to_previous))
}

/// # 一次「落库 + 推送 + 回填」的结果
struct PushOutcome {
    /// 新发布记录 id
    release_id: u64,
    /// 新版本号
    version: i32,
    /// 实际写入的完整 KV key（含环境前缀）
    consul_key: String,
    /// Consul 返回的 `ModifyIndex`
    modify_index: Option<u64>,
}

/// # 落库 → 推送 KV → 回填
///
/// 发布和回滚共用这一段：两者的区别只在「内容从哪来」，之后的动作完全一样。
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
/// - `consul_key`：实例的 KV key
/// - `content`：完整 TOML
/// - `checksum`：内容的 sha256
/// - `operator_id`：操作者 ID
/// - `remark`：发布备注（已归一化）；回滚时自动写「回滚自 vX」
/// - `warnings`：调用方已有的告警，回填失败会往里追加
///
/// ## 返回值
/// [`PushOutcome`]
///
/// ## 错误
/// - KV 客户端没初始化 → 500
/// - 版本号连续冲突 → 400（并发发布，让调用方重试）
/// - 落库失败 → 对应错误
/// - 推送失败 → 500，`detail` 里说明「记录已生成、状态未推送」
async fn create_and_push<C>(
    db: &C,
    gateway_id: u64,
    consul_key: &str,
    content: &str,
    content_checksum: &str,
    operator_id: u64,
    remark: Option<&str>,
    warnings: &mut Vec<String>,
) -> Result<PushOutcome, SvcError>
where
    C: ConnectionTrait + Sync,
{
    // KV 客户端先就位：拿不到就别落库，免得留下一条永远推不出去的记录
    let kv = get_consul_kv().map_err(kv_err)?;

    let model = insert_release(
        db,
        gateway_id,
        content,
        content_checksum,
        operator_id,
        remark,
    )
    .await?;

    let full_key = kv.full_key(consul_key);
    let written = match kv.put(consul_key, content).await {
        Ok(written) => written,
        Err(err) => {
            return Err(SvcError::Runtime(anyhow::anyhow!(
                "发布记录已生成（v{}，release #{}，状态为「未推送」），但写入 Consul KV [{full_key}] 失败：{err}",
                model.version,
                model.id
            )));
        }
    };

    // ---- 回读校验 ----
    //
    // 两个作用：
    // 1. Consul 的 KV PUT 不返回 `X-Consul-Index`，索引只能读出来
    // 2. 「响应体 true」只代表 Consul 收下了请求，不代表读出来就是这份内容
    //    （中间可能有代理、可能有另一个发布在写同一个 key）
    let modify_index = match kv.get(consul_key).await {
        Ok(Some(read)) => {
            if crate::render::checksum(&read.content) != content_checksum {
                warnings.push(format!(
                    "写入成功但回读的内容与本次渲染不一致（ModifyIndex {}）——\
                     可能有另一个发布正在同时写同一个 key，请核对",
                    read.modify_index
                ));
            }
            Some(read.modify_index)
        }
        Ok(None) => {
            warnings.push(
                "写入返回成功，但回读时 key 不存在（Consul 集群可能尚未同步），请稍后核对"
                    .to_string(),
            );
            None
        }
        Err(err) => {
            // 读不回来不影响结论：写已经成功了。只是拿不到索引。
            warn!("写入后回读 Consul KV 失败：{err}");
            None
        }
    };

    // 回填失败不判发布失败：KV 已经写成功了，配置就是生效了。
    // 这时候报错等于让用户以为没发出去、再点一次。
    if let Err(err) = mark_pushed(db, model.id, operator_id).await {
        error!(
            release_id = model.id,
            version = model.version,
            "配置已写入 Consul，但发布记录回填失败：{err:?}"
        );
        warnings.push(format!(
            "配置已写入 Consul KV（ModifyIndex {}），但发布记录 #{} 回填失败：\
             该记录仍显示「未推送」，请手工核对",
            modify_index
                .map(|index| index.to_string())
                .unwrap_or_else(|| "未知".to_string()),
            model.id
        ));
    }

    Ok(PushOutcome {
        release_id: model.id as u64,
        version: model.version,
        consul_key: written.key,
        modify_index,
    })
}

/// # 分配版本号并落库
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id`：网关实例 id
/// - `content` / `checksum`：本次要发布的内容与摘要
/// - `operator_id`：操作者 ID
/// - `remark`：发布备注；`None` 表示未填写
///
/// ## 返回值
/// 落库后的完整 `Model`（含生成的雪花 ID）
///
/// ## 错误
/// 连续 3 次撞上唯一约束时返回 400「另一个发布正在进行」
///
/// ## 为什么要有重试
///
/// 「最大版本号 + 1」这个读-算-写不是原子的。两个管理员同时点发布，都会算出
/// 同一个号，只有一个能写进去——`(gateway_id, version)` 的唯一约束把第二个挡住。
/// 这时候正确的处理是重新取号再试，而不是把错误甩给用户：他的请求本身没问题，
/// 只是碰上了。重试 3 次还撞说明有东西在死循环（或者有人脚本狂点），才报出去。
async fn insert_release<C>(
    db: &C,
    gateway_id: u64,
    content: &str,
    content_checksum: &str,
    operator_id: u64,
    remark: Option<&str>,
) -> Result<ReleaseModel, SvcError>
where
    C: ConnectionTrait + Sync,
{
    /// 取号 + 落库的最大尝试次数
    const MAX_ATTEMPTS: u8 = 3;

    let gateway_id_i64 = to_i64(gateway_id)?;
    let operator_id_i64 = to_i64(operator_id)?;

    for attempt in 1..=MAX_ATTEMPTS {
        let version = next_version(db, gateway_id_i64).await?;

        let active = ReleaseActiveModel {
            gateway_id: Set(gateway_id_i64),
            version: Set(version),
            content: Set(content.to_string()),
            checksum: Set(content_checksum.to_string()),
            remark: Set(remark.map(str::to_string)),
            pushed: Set(false),
            creater_id: Set(operator_id_i64),
            ..Default::default()
        };

        match UiamGatewayReleaseDao::insert(active, db).await {
            Ok(model) => return Ok(model),
            Err(DaoError::DuplicateKey(key, value)) => {
                warn!(
                    gateway_id,
                    version, attempt, "版本号被并发占用（{key} = {value}），重新取号"
                );
            }
            Err(err) => return Err(SvcError::from(err)),
        }
    }

    Err(SvcError::Validation(
        validator::ValidationError::new("version_conflict").with_message(Cow::Owned(format!(
            "连续 {MAX_ATTEMPTS} 次分配版本号都被占用，可能有另一个发布正在进行，请稍后重试"
        ))),
    ))
}

/// # 归一化发布备注
///
/// 首尾空白去掉；空串按未填写处理；超过 200 字直接拒绝而不是截断——悄悄截掉后半句
/// 会让人以为备注已经记全了，回看时反而误导。
fn normalize_remark(remark: Option<&str>) -> Result<Option<String>, SvcError> {
    let Some(trimmed) = remark.map(str::trim).filter(|text| !text.is_empty()) else {
        return Ok(None);
    };
    if trimmed.chars().count() > 200 {
        return Err(SvcError::Validation(
            validator::ValidationError::new("remark")
                .with_message(Cow::Borrowed("发布备注最多 200 字")),
        ));
    }
    Ok(Some(trimmed.to_string()))
}

/// # 取下一个可用版本号
///
/// ## 参数
/// - `db`：数据库连接
/// - `gateway_id_i64`：网关实例 id（已转成库里的 `INT8`）
///
/// ## 返回值
/// 该实例当前最大版本号 + 1；一版都没有时是 1
async fn next_version<C>(db: &C, gateway_id_i64: i64) -> Result<i32, SvcError>
where
    C: ConnectionTrait + Sync,
{
    let latest = ReleaseEntity::find()
        .filter(crate::mo::uiam_gateway_release::Column::GatewayId.eq(gateway_id_i64))
        .order_by_desc(crate::mo::uiam_gateway_release::Column::Version)
        .limit(1)
        .one(db)
        .await
        .map_err(db_err)?;

    Ok(latest.map(|model| model.version + 1).unwrap_or(1))
}

/// # 回填「已推送」
///
/// ## 参数
/// - `db`：数据库连接
/// - `release_id`：发布记录 id
/// - `operator_id`：操作者 ID
///
/// ## 返回值
/// 成功 `Ok(())`
///
/// ## 错误
/// 库错误
///
/// ## 说明
/// 只改 `pushed` / `pushed_ms` / `updater_id` / `update_ms` 四列。发布记录的主体
/// （`content` / `checksum` / `version`）落库即不可变——回滚靠新增版本，不靠改历史。
async fn mark_pushed<C>(db: &C, release_id: i64, operator_id: u64) -> Result<(), SvcError>
where
    C: ConnectionTrait + Sync,
{
    let now = wheel_rs::time_utils::now_ms() as i64;
    let active = ReleaseActiveModel {
        pushed: Set(true),
        pushed_ms: Set(Some(now)),
        updater_id: Set(to_i64(operator_id)?),
        update_ms: Set(now),
        ..Default::default()
    };

    ReleaseEntity::update_many()
        .set(active)
        .filter(crate::mo::uiam_gateway_release::Column::Id.eq(release_id))
        .exec(db)
        .await
        .map_err(db_err)?;

    Ok(())
}

/// # KV 的当前状态
///
/// 发布前必须先看清「KV 里现在是什么」，因为「要不要跳过」和「要不要提醒」
/// 都取决于它。把三种结果显式建模，比用 `Option<Option<String>>` 猜要清楚。
enum KvState {
    /// 读到了内容
    Present {
        /// 内容原文
        content: String,
        /// Consul 的 `ModifyIndex`
        modify_index: u64,
    },
    /// key 不存在（从没发布过，或者被删了）
    Missing,
    /// 读失败（Consul 不可达、ACL 拒绝、响应读不懂）
    Unknown(String),
}

/// # 读 KV 现状
///
/// ## 参数
/// - `consul_key`：实例的 `consul_key`（裸 key）
///
/// ## 返回值
/// [`KvState`]；**不返回错误**——读不到也是一种状态，由调用方决定怎么处理
///
/// ## 说明
/// 这里刻意把错误吞掉转成 [`KvState::Unknown`]：KV 读失败不该让「发布」
/// 这个动作直接失败（读和写是两条权限路径，读不到不等于写不了）。
/// 状态本身会变成一条告警，用户看得见。
async fn read_kv(consul_key: &str) -> KvState {
    let kv = match get_consul_kv() {
        Ok(kv) => kv,
        Err(err) => return KvState::Unknown(err.to_string()),
    };
    let full_key = kv.full_key(consul_key);
    match kv.get(consul_key).await {
        Ok(Some(read)) => KvState::Present {
            content: read.content,
            modify_index: read.modify_index,
        },
        Ok(None) => KvState::Missing,
        Err(err) => {
            warn!("读取 Consul KV [{full_key}] 失败：{err}");
            KvState::Unknown(err.to_string())
        }
    }
}

/// # KV 现状相对数据库发布记录的偏差分级
///
/// 以前这里只有一个 `drift_note`，把「KV 有手工改动」和「KV 读不到/key 不存在」
/// 混成同一句告警。问题是前者是**真的会盖掉东西**，后者只是信息不足；
/// 一条告警在界面上和另外几条提示长得一样，点过一次就再也没人看。
/// 发布是「用库覆盖线上」，所以这里必须按后果分级：确认存在手工内容就**硬拦**，
/// 只有显式确认过才放行。
#[derive(Debug, PartialEq, Eq)]
enum KvDrift {
    /// KV 与最新发布记录一致（或本来就没有可比对的内容）
    Clean,
    /// 信息不足：读不到、或 key 不存在。只提示，不拦（发布本来就会写它）
    Notice(String),
    /// KV 里确实有一份不是这套系统发出去的内容。默认拒绝覆盖
    Conflict(String),
}

impl KvDrift {
    /// 需要展示给用户的话（冲突也要展示，哪怕还没放行）
    fn notice(&self) -> Option<String> {
        match self {
            KvDrift::Clean => None,
            KvDrift::Notice(text) | KvDrift::Conflict(text) => Some(text.clone()),
        }
    }

    /// 冲突时给出「怎么继续」的明确指令，而不是让人猜哪个开关能过
    fn rejection(&self) -> Option<String> {
        match self {
            KvDrift::Conflict(text) => Some(format!(
                "{text}；先把改动同步回数据库，再走正常发布；\
                 确认要按库里的配置覆盖线上，请带 allowKvDrift=true 重试"
            )),
            KvDrift::Clean | KvDrift::Notice(_) => None,
        }
    }
}

/// # 回读 KV 并与数据库最新一版比对
///
/// 摘要用的是 `checksum()`（`sha256(content)`）——与 `release.checksum` 同一口径。
/// 不要在这里解析成配置结构体：跨平面只有原文可比（详见审计文档 §11）。
fn classify_kv_drift(
    state: &KvState,
    full_key: &str,
    latest: Option<&ReleaseModel>,
    pushed_baseline: Option<&ReleaseModel>,
) -> KvDrift {
    classify_kv_drift_light(
        state,
        full_key,
        latest.map(|m| (m.checksum.as_str(), m.pushed, m.version)),
        pushed_baseline.map(|m| (m.checksum.as_str(), m.pushed, m.version)),
    )
}

/// 可单测的轻量入口：判定只需要「摘要 / 推没推 / 版本号」三件事，
/// 没必要为了造一个 `ReleaseModel` 把整个 ORM 模型拖进来。
fn classify_kv_drift_light(
    state: &KvState,
    full_key: &str,
    latest: Option<(&str, bool, i32)>,
    pushed_baseline: Option<(&str, bool, i32)>,
) -> KvDrift {
    match state {
        // 读不到就必须说：这次是「闭着眼睛推」。但真正执行 PUT 时同样会失败，
        // 不必在预检阶段额外拦一道，否则 Consul 抖动时连正常发布都做不了
        KvState::Unknown(reason) => KvDrift::Notice(format!(
            "无法读取 Consul KV [{full_key}] 的现状（{reason}），本次发布将直接覆盖"
        )),
        // KV 里没有，但库说推过 —— 网关可能在用本地兜底跑，管理面却以为下发过了
        KvState::Missing => pushed_baseline
            .map(|(_, _, version)| {
                KvDrift::Notice(format!(
                    "数据库记录显示 v{} 已推送，但 Consul KV [{full_key}] 里没有这个 key\
                     （被删了或换了 Consul？）——本次发布会重新写入",
                    version
                ))
            })
            .unwrap_or(KvDrift::Clean),
        KvState::Present {
            content,
            modify_index,
        } => {
            let current = checksum(content);
            // 与「这套系统发出去过的版本」比，而不是只与最新记录比：
            // 最新记录可能是改了库还没发，也可能是 PUT 成功但回填 pushed 失败。
            let from_us = [latest, pushed_baseline]
                .into_iter()
                .flatten()
                .any(|(sum, _, _)| sum == current);
            if from_us {
                return KvDrift::Clean;
            }
            match pushed_baseline.or(latest) {
                None => KvDrift::Conflict(format!(
                    "Consul KV [{full_key}] 里已有内容（ModifyIndex {modify_index}），\
                     但数据库没有任何已发布记录——可能是手工写入或从别处导入的，本次发布会覆盖它"
                )),
                Some((_, _, version)) => KvDrift::Conflict(format!(
                    "Consul KV [{full_key}] 的内容与数据库已发布版本（v{}）不一致\
                     （ModifyIndex {modify_index}）——可能有人手工改过，本次发布会覆盖它",
                    version
                )),
            }
        }
    }
}

/// # 保留给回滚的纯告警视图
///
/// 紧急回滚不该被漂移挡住，所以回滚仍只要那句话，不需要硬闸门。
fn drift_note(state: &KvState, full_key: &str, latest: Option<&ReleaseModel>) -> Option<String> {
    // 回滚是紧急动作，只借这套分级拿提示语；它没有独立的「线上基线」查询，
    // 拿同一条记录填两个位置即可（反正不会被 rejection 拦住）
    classify_kv_drift(state, full_key, latest, latest).notice()
}

/// # 比对历史内容与当前线上版本的结构差异
///
/// 回滚不重新渲染，但仍然要回答「这次回滚要不要重启」。做法是拿两边的
/// `content` 各自解析成 `AppConfig`，再走同一个 `structural_change`。
///
/// ## 参数
/// - `target`：要回滚到的发布记录
/// - `latest`：当前最新一版（线上）
/// - `warnings`：解析失败时往里追加告警
///
/// ## 返回值
/// - `Some(_)`：有结构性变更，需要重启
/// - `None`：没有结构性变更，**或者判断不出来**
///
/// ## 为什么判断不出来时不拦
///
/// 回滚是应急动作。历史内容读不懂（gatex 升级后字段变了、早期数据手工补录）
/// 时，最坏的结果是「推上去网关起不来」——但那也得推了才知道，而且回滚的
/// 目标本来就是「回到一个曾经能跑的版本」。这里只告警，把决定权留给用户。
fn compare_structural(
    target: &ReleaseModel,
    latest: Option<&ReleaseModel>,
    warnings: &mut Vec<String>,
) -> Option<String> {
    let Some(latest) = latest else {
        // 没有「当前版本」可比：这种情况只会出现在 target 就是唯一一版时，
        // 而那种情况下 rollback 会先被「内容已在线上」拦掉。
        return None;
    };

    let old = toml::from_str::<gatex_svr::config::AppConfig>(&latest.content);
    let new = toml::from_str::<gatex_svr::config::AppConfig>(&target.content);
    match (old, new) {
        (Ok(old), Ok(new)) => gatex_svr::config::structural_change(&old, &new),
        (Err(err), _) => {
            warnings.push(format!(
                "无法判断回滚是否需要重启：当前版本 v{} 的内容读不懂（{err}），\
                 请自行确认网关是否需要重启",
                latest.version
            ));
            None
        }
        (_, Err(err)) => {
            warnings.push(format!(
                "无法判断回滚是否需要重启：目标版本 v{} 的内容读不懂（{err}）。\
                 这份内容可能来自更早的 gatex 版本，推上去可能装不起来",
                target.version
            ));
            None
        }
    }
}

/// # 结构性变更的确认闸门
///
/// ## 参数
/// - `structural`：结构变更说明
/// - `confirmed`：调用方是否已确认
///
/// ## 返回值
/// 无结构变更、或已确认时 `Ok(())`
///
/// ## 错误
/// 有结构变更但没确认时返回 400，`msg` 里带完整原因和下一步动作
///
/// ## 为什么要这道闸
///
/// 结构性变更意味着网关进程要重启，期间所有在途请求会断。这是个几十秒的
/// 服务中断，不能因为「顺手点了一下发布」就发生。所以强制走「先预览 →
/// 看见这句话 → 带上 confirmRestart 再来」。
fn ensure_restart_confirmed(structural: Option<&str>, confirmed: bool) -> Result<(), SvcError> {
    match structural {
        Some(change) if !confirmed => Err(SvcError::Validation(
            validator::ValidationError::new("structural_change").with_message(Cow::Owned(format!(
                "{change}\n本次发布会重启网关（期间在途请求会断），确认无误后带上 confirmRestart=true 重新提交"
            ))),
        )),
        _ => Ok(()),
    }
}

/// # 解析出「会写到哪个 KV key」
///
/// 跳过发布时不写 KV，但返回值里仍要给出完整 key，否则前端没法核对
/// 「这条记录对应 KV 里的哪一个键」。
///
/// ## 参数
/// - `key`：实例的 `consul_key`（裸 key）
///
/// ## 返回值
/// 含环境前缀的完整 key；KV 客户端没初始化时退回裸 key
fn resolve_consul_key(key: &str) -> String {
    get_consul_kv()
        .map(|kv| kv.full_key(key))
        .unwrap_or_else(|_| key.to_string())
}

/// 把发布记录精简成渲染器要的「上一版」
fn to_previous(model: &ReleaseModel) -> PreviousRelease {
    PreviousRelease {
        id: model.id as u64,
        content: model.content.clone(),
    }
}

/// 把渲染结果拍成预览 VO
fn to_preview(id: u64, rendered: RenderedConfig) -> UiamGatewayRenderPreviewVo {
    UiamGatewayRenderPreviewVo {
        gateway_id: U64(id),
        toml: rendered.toml,
        checksum: rendered.checksum,
        http_listeners: rendered.report.http_listeners as u32,
        tcp_listeners: rendered.report.tcp_listeners as u32,
        routes: rendered.report.routes as u32,
        tcp_routes: rendered.report.tcp_routes as u32,
        balancers: rendered.report.balancers as u32,
        structural_change: rendered.structural_change,
        warnings: rendered.warnings,
    }
}

/// 发布/预览前向 adm 核对所有已启用 HTTP 路由的 app_code。
///
/// 只校验本次实际渲染进配置的绑定；未绑定路由完全不受影响。
/// adm 不可达、未配置服务密钥或返回未知/停用应用时一律拒绝，避免把一个
/// 必然 502 的认证配置悄悄推到网关。适配器兼容表与 Task 1 矩阵对应。
async fn validate_published_app_bindings(input: &RenderInput) -> Result<(), String> {
    let enabled_listeners: std::collections::BTreeSet<u64> = input
        .listeners
        .iter()
        .filter(|listener| listener.enabled)
        .map(|listener| listener.id.0)
        .collect();
    let mut routes = Vec::new();
    // 直接读管理面路由 VO，保留路由名称用于错误提示；停用监听器/路由不会发布。
    for route in &input.routes {
        if !route.enabled || !enabled_listeners.contains(&route.listener_id) {
            continue;
        }
        if let Some(code) = route.app_code.as_deref().filter(|code| !code.trim().is_empty()) {
            routes.push((route.name.clone(), code.to_string()));
        }
    }
    if routes.is_empty() {
        return Ok(());
    }
    let codes: Vec<String> = routes.iter().map(|(_, code)| code.clone()).collect();
    let bindings = crate::adm_client::validate_app_bindings(&codes).await?;
    validate_binding_compatibility(&routes, &bindings)
}

/// 纯函数校验，便于覆盖发布前拒绝矩阵；不访问网络或数据库。
fn validate_binding_compatibility(
    routes: &[(String, String)],
    bindings: &[crate::adm_client::AdmAppBinding],
) -> Result<(), String> {
    for (route_name, code) in routes {
        let binding = bindings.iter().find(|item| &item.app_code == code).ok_or_else(|| {
            format!("路由「{route_name}」绑定的应用 {code} 未返回校验结果")
        })?;
        if !binding.exists {
            return Err(format!("路由「{route_name}」绑定的应用 {code} 不存在"));
        }
        if !binding.enabled {
            return Err(format!("路由「{route_name}」绑定的应用 {code} 已停用"));
        }
        let adapter = binding.adapter.as_deref().unwrap_or("none");
        let compatible = match code.as_str() {
            "consul" => matches!(adapter, "none" | "consul-token" | "static-header"),
            "rabbitmq" => matches!(adapter, "none" | "basic"),
            "node-red" => matches!(adapter, "none" | "bearer" | "node-red"),
            "dbx" => matches!(adapter, "none" | "dbx-session"),
            "adminer" => matches!(adapter, "none" | "adminer-form"),
            // PowerJob 4.3.9 未建立安全用户会话，即使选择适配器也不允许发布。
            "power-job" => adapter == "none",
            "magic-api" => matches!(adapter, "none" | "magic-token"),
            "redis-insight" | "redis-web" | "redis-web-app" => adapter == "none",
            "amis-web" | "unity" => adapter == "none",
            // 新接入的自定义应用由 adm 已登记的适配器约束；这里不按未知编码猜测协议。
            _ => true,
        };
        if !compatible {
            return Err(format!(
                "路由「{route_name}」的应用 {code} 与认证适配器 {adapter} 不兼容"
            ));
        }
    }
    Ok(())
}

fn binding_err(reason: String) -> SvcError {
    SvcError::Validation(
        validator::ValidationError::new("appCode").with_message(Cow::Owned(reason)),
    )
}

/// # 渲染错误转成 `SvcError`
///
/// `RenderError` 的 Display 已包含具体路由与字段；渲染失败通常是用户配置错误，
/// 因此映射为 400 Validation，而不是固定成「运行时错误」的 500。
fn render_err(err: crate::render::RenderError) -> SvcError {
    SvcError::Validation(
        validator::ValidationError::new("render").with_message(Cow::Owned(err.to_string())),
    )
}

/// # KV 错误转成 `SvcError`
///
/// 走 `Runtime`（500）而不是 `Validation`（400）：Consul 写不进去是**服务端
/// 侧**的问题（依赖挂了、ACL 没配、网络不通），不是调用方参数错了。让用户
/// 改参数是没用的。
///
/// `msg` 会是「运行时错误」，真正的原因在 `detail` 里——这是框架的固定映射，
/// 换来的是「5xx 就是服务端的事」这个一眼能看懂的信号。
fn kv_err(err: crate::kv::KvError) -> SvcError {
    SvcError::Runtime(anyhow::anyhow!("{err}"))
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

/// 库错误转成 `SvcError`
fn db_err(err: sea_orm::DbErr) -> SvcError {
    SvcError::from(DaoError::parse_db_err(err))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 造一个预检结论，只关心「会怎样」而不关心具体配置
    fn plan(action: Result<PlannedAction, String>) -> GatewayPlan {
        GatewayPlan {
            gateway_id: 7,
            name: "gatex-rs-svr01".to_string(),
            consul_key: "gatex-rs-svr01.toml".to_string(),
            action,
        }
    }

    fn action(
        up_to_date: bool,
        structural_change: Option<&str>,
        online_version: Option<i32>,
    ) -> PlannedAction {
        PlannedAction {
            checksum: "abc".to_string(),
            structural_change: structural_change.map(str::to_string),
            up_to_date,
            online_version,
        }
    }

    fn binding(code: &str, exists: bool, enabled: bool, adapter: &str) -> crate::adm_client::AdmAppBinding {
        crate::adm_client::AdmAppBinding {
            app_code: code.into(),
            exists,
            enabled,
            adapter: Some(adapter.into()),
            open_mode: Some("iframe".into()),
        }
    }

    #[test]
    fn 应用绑定拒绝缺失停用和不兼容适配器() {
        let routes = vec![("队列页".to_string(), "rabbitmq".to_string())];
        assert!(validate_binding_compatibility(
            &routes,
            &[binding("rabbitmq", false, false, "none")]
        )
        .unwrap_err()
        .contains("不存在"));
        assert!(validate_binding_compatibility(
            &routes,
            &[binding("rabbitmq", true, false, "none")]
        )
        .unwrap_err()
        .contains("已停用"));
        assert!(validate_binding_compatibility(
            &routes,
            &[binding("rabbitmq", true, true, "dbx-session")]
        )
        .unwrap_err()
        .contains("不兼容"));
        assert!(validate_binding_compatibility(&routes, &[]).is_err());
    }

    #[test]
    fn 高风险应用只允许_none且自定义应用不被误判() {
        for code in ["power-job", "redis-insight", "amis-web", "unity"] {
            let routes = vec![("入口".to_string(), code.to_string())];
            assert!(validate_binding_compatibility(
                &routes,
                &[binding(code, true, true, "basic")]
            )
            .is_err());
            assert!(validate_binding_compatibility(
                &routes,
                &[binding(code, true, true, "none")]
            )
            .is_ok());
        }
        let routes = vec![("新应用".to_string(), "custom-tool".to_string())];
        assert!(validate_binding_compatibility(
            &routes,
            &[binding("custom-tool", true, true, "bearer")]
        )
        .is_ok());
    }

    #[test]
    fn 预检把四种结局分清楚() {
        // 「已是最新」优先于「会重启」：内容都没变，就不该拿重启去吓人。
        // 顺序颠倒会让一次什么都没改的发布显示成「需要重启」。
        let up_to_date = plan(Ok(action(true, Some("监听地址变了"), Some(3))));
        let item = up_to_date.dry_run_item();
        assert_eq!(item.status, "up-to-date");
        assert!(item.message.contains("v3"), "{}", item.message);

        let restart = plan(Ok(action(false, Some("监听地址变了"), None)));
        let item = restart.dry_run_item();
        assert_eq!(item.status, "would-restart");
        assert!(item.message.contains("监听地址变了"), "{}", item.message);

        let plain = plan(Ok(action(false, None, None)));
        assert_eq!(plain.dry_run_item().status, "would-publish");

        let broken = plan(Err("配置装不起来：qps 必须大于 0".to_string()));
        let item = broken.dry_run_item();
        assert_eq!(item.status, "failed");
        assert_eq!(item.name, "gatex-rs-svr01");
    }

    #[test]
    fn 失败信息必须带实例名() {
        // 批量发布一次涉及好几台，只报雪花 ID 的话用户没法定位是哪一台
        let plan = plan(Err("配置装不起来".to_string()));
        assert!(
            plan.failed_item("配置装不起来".to_string())
                .name
                .contains("gatex")
        );
        assert_eq!(plan.reason(), "配置装不起来");
    }

    #[test]
    fn 空列表不报错() {
        // 批量按钮在没勾选时不该变成一个「参数错误」弹窗
        let vo = UiamGatewayBatchPublishVo {
            dry_run: true,
            items: Vec::new(),
            published: 0,
            skipped: 0,
            failed: 0,
            warnings: vec!["没有选中任何网关实例".to_string()],
        };
        assert_eq!(vo.items.len(), 0);
        assert_eq!(vo.warnings.len(), 1);
    }

    #[test]
    fn 发布备注去掉首尾空白且空串按未填写() {
        assert_eq!(
            normalize_remark(Some("  合并 consul 路由  ")).unwrap(),
            Some("合并 consul 路由".to_string())
        );
        assert_eq!(normalize_remark(Some(" \t\n ")).unwrap(), None);
        assert_eq!(normalize_remark(None).unwrap(), None);
    }

    #[test]
    fn 发布备注超过两百字直接拒绝而不是截断() {
        let too_long = "备".repeat(201);
        assert!(normalize_remark(Some(&too_long)).is_err());
        let just_fit = "备".repeat(200);
        assert!(normalize_remark(Some(&just_fit)).is_ok());
    }

    #[test]
    fn kv与发布记录不同必须拒发并说清怎么放行() {
        // 「只告警不拦」在这里等于没人看：发布是拿库覆盖线上，
        // 盖掉手工配置不会报错，等发现已经被覆盖掉了
        let kv = KvState::Present {
            content: "a = 1\n".to_string(),
            modify_index: 7,
        };
        let released = checksum("b = 2\n");
        let drift = classify_kv_drift_light(
            &kv,
            "gatex.toml",
            Some((&released, true, 4)),
            Some((&released, true, 4)),
        );
        assert!(matches!(drift, KvDrift::Conflict(_)));
        let reason = drift.rejection().unwrap();
        assert!(reason.contains("allowKvDrift=true"), "{reason}");
        assert!(reason.contains("v4"), "{reason}");
        assert!(drift.notice().is_some(), "冲突也要在界面上显示原因");
    }

    #[test]
    fn 同一份原文不算漂移() {
        // 比的是 sha256(bytes)，不是重新解析出来的结构体
        let content = "[db]\nurl = \"x\"\n".to_string();
        let sum = checksum(&content);
        let drift = classify_kv_drift_light(
            &KvState::Present {
                content: content.clone(),
                modify_index: 9,
            },
            "gatex.toml",
            Some((&sum, true, 4)),
            Some((&sum, true, 4)),
        );
        assert_eq!(drift, KvDrift::Clean);
        assert!(drift.rejection().is_none());
    }

    #[test]
    fn 读不到与key不存在只提示不拦() {
        // Consul 抖动不该让正常发布整体失败；这两种情况本来也没有内容可被盖掉
        let unknown = classify_kv_drift_light(&KvState::Unknown("timeout".into()), "k", None, None);
        assert!(unknown.rejection().is_none());
        assert!(unknown.notice().unwrap().contains("timeout"));

        let missing = classify_kv_drift_light(&KvState::Missing, "k", None, Some(("x", true, 3)));
        assert!(missing.rejection().is_none());
        assert!(missing.notice().unwrap().contains("v3"));

        let never_pushed = classify_kv_drift_light(&KvState::Missing, "k", None, None);
        assert_eq!(never_pushed, KvDrift::Clean);
    }

    #[test]
    fn kv有内容但数据库没有发布记录也算冲突() {
        // 手工写入或从别处导入的配置：库里无从判断它是什么，不能默默盖掉
        let drift = classify_kv_drift_light(
            &KvState::Present {
                content: "手工写的\n".to_string(),
                modify_index: 11,
            },
            "k",
            None,
            None,
        );
        assert!(matches!(drift, KvDrift::Conflict(_)));
        assert!(drift.rejection().is_some());
    }

    #[test]
    fn 线上还停在上一版不算漂移() {
        // 正常改了库里的配置还没发，KV 当然还是上一版；
        // 或上一次 PUT 成功但回填 pushed 失败，KV 是最新那条 unpushed 的内容。
        // 这两种都不是「有人手工改了 KV」，不能把发布卡住。
        let content = "上一版\n".to_string();
        let old = checksum(&content);
        let kv = KvState::Present {
            content: content.clone(),
            modify_index: 3,
        };

        let edited_db = classify_kv_drift_light(
            &kv,
            "k",
            Some((&checksum("新配置\n"), false, 5)),
            Some((&old, true, 4)),
        );
        assert_eq!(edited_db, KvDrift::Clean);

        let backfill_failed = classify_kv_drift_light(
            &KvState::Present {
                content: "新配置\n".to_string(),
                modify_index: 4,
            },
            "k",
            Some((&checksum("新配置\n"), false, 5)),
            Some((&old, true, 4)),
        );
        assert_eq!(backfill_failed, KvDrift::Clean);
    }
}
