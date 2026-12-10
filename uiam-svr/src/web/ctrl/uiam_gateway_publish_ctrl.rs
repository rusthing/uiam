//! # 网关发布控制器
//!
//! 五个非 CRUD 的动作：
//!
//! | 方法 | 路径 | 作用 |
//! |---|---|---|
//! | `GET` | `/uiam/gateway/render-preview/{id}` | 只渲染，看结果 |
//! | `POST` | `/uiam/gateway/publish/{id}` | 渲染 + 落库 + 推 KV |
//! | `POST` | `/uiam/gateway/rollback/{id}` | 历史版本原样重推（`id` 是**发布记录** id） |
//! | `GET` | `/uiam/gateway/receipts/{id}` | 各副本的生效情况（网关写回的回执） |
//! | `POST` | `/uiam/gateway/publish-batch` | 一次发布多个实例（先全预检，再逐个发） |
//!
//! 与 CRUD 路由分开的原因：`#[router(crud)]` 与 `#[router(routes ...)]` 各自
//! 生成一棵路由树、各自按 ctrl 名推导前缀，混在一起没法给「发布」这类动作
//! 单独定路径。
//!
//! ## 发布和回滚都必须带 `X-User-Id`
//!
//! 要记「谁发的」——这是审计的唯一线索（一期不建 `uiam_audit_log`，审计就落在
//! `release.creater_id` 上）。预览其实不需要用户身份，但三个接口放在同一棵
//! 路由树里，统一要求反而少一种「这个接口要不要带」的记忆负担。

use crate::svc::{
    BatchPublishOptions, PublishOptions, RollbackOptions, publish, publish_batch, receipts,
    render_preview, rollback,
};
use axum::debug_handler;
use axum::extract::Path;
use axum::http::HeaderMap;
use axum::response::Json;
use robotech::api::Ro;
use robotech::macros::log_call;
use robotech::web::CtrlError;
use robotech::web::ctrl_utils::get_current_user_id;
use uiam_api::dto::{UiamGatewayPublishBatchDto, UiamGatewayPublishDto, UiamGatewayRollbackDto};
use uiam_api::vo::{
    UiamGatewayBatchPublishVo, UiamGatewayPublishVo, UiamGatewayReceiptsVo,
    UiamGatewayRenderPreviewVo,
};

/// # 渲染预览
///
/// ## 路径参数
/// * `id` - 网关实例 ID
///
/// ## 返回值
/// * `Ro<UiamGatewayRenderPreviewVo>` - TOML 全文、摘要、计数、结构变更说明、告警
/// * 实例不存在返回 404
#[utoipa::path(
    get,
    path = "/uiam/gateway/render-preview/{id}",
    params(("id" = u64, Path, description = "网关实例 ID")),
    responses((status = OK, body = Ro<UiamGatewayRenderPreviewVo>))
)]
#[debug_handler]
#[log_call]
pub async fn render_preview_handler(
    Path(id): Path<u64>,
) -> Result<Json<Ro<UiamGatewayRenderPreviewVo>>, CtrlError> {
    let data = render_preview(id).await?;
    Ok(Json(Ro::success("渲染完成".to_string()).extra(Some(data))))
}

/// # 发布
///
/// 把库里当前配置渲染成完整 TOML 并推到 Consul KV，产生一个新版本。
///
/// ## 路径参数
/// * `id` - 网关实例 ID
///
/// ## 请求体
/// * `UiamGatewayPublishDto` - `force`（内容没变也推）、`confirmRestart`（已确认重启）、
///   `allowKvDrift`（已确认覆盖手工改动的 KV）、`remark`（可选发布备注，最多 200 字）
///
/// ## 请求头
/// * `X-User-Id` - 操作者 ID，记进发布记录的 `creater_id`，必需
///
/// ## 返回值
/// * `Ro<UiamGatewayPublishVo>` - 新版本号、摘要、是否真的推了、`ModifyIndex`、告警
/// * 有结构性变更但没带 `confirmRestart` 返回 400，`msg` 说明为什么要重启
/// * KV 里有手工内容且没带 `allowKvDrift` 返回 400，`msg` 说明如何同步或确认覆盖
/// * Consul 写失败返回 500，`detail` 说明「记录已生成、状态未推送」
#[utoipa::path(
    post,
    path = "/uiam/gateway/publish/{id}",
    params(("id" = u64, Path, description = "网关实例 ID")),
    request_body = UiamGatewayPublishDto,
    responses((status = OK, body = Ro<UiamGatewayPublishVo>))
)]
#[debug_handler]
#[log_call]
pub async fn publish_handler(
    headers: HeaderMap,
    Path(id): Path<u64>,
    Json(dto): Json<UiamGatewayPublishDto>,
) -> Result<Json<Ro<UiamGatewayPublishVo>>, CtrlError> {
    let operator_id = get_current_user_id(&headers)?.0;
    let options = PublishOptions {
        operator_id,
        force: dto.force,
        confirm_restart: dto.confirm_restart,
        allow_kv_drift: dto.allow_kv_drift,
        remark: dto.remark,
    };

    let data = publish(id, options).await?;
    let message = if data.skipped {
        format!("内容与线上版本一致（v{}），未重复推送", data.version)
    } else {
        format!("已发布 v{}", data.version)
    };
    Ok(Json(Ro::success(message).extra(Some(data))))
}

/// # 回滚
///
/// 把某条历史发布记录的 `content` **原样**再推一次，产生一条新版本记录。
/// 不重新渲染——重渲染得到的是「现在的配置」，不是「当初发出去的那一份」。
///
/// ## 路径参数
/// * `id` - **发布记录** ID（不是网关实例 ID）
///
/// ## 请求体
/// * `UiamGatewayRollbackDto` - `confirmRestart`（已确认重启）
///
/// ## 请求头
/// * `X-User-Id` - 操作者 ID，记进新版本记录的 `creater_id`，必需
///
/// ## 返回值
/// * `Ro<UiamGatewayPublishVo>` - 新版本号、摘要、`ModifyIndex`、告警
/// * 记录不存在返回 404
/// * 需要重启但没确认返回 400
#[utoipa::path(
    post,
    path = "/uiam/gateway/rollback/{id}",
    params(("id" = u64, Path, description = "发布记录 ID")),
    request_body = UiamGatewayRollbackDto,
    responses((status = OK, body = Ro<UiamGatewayPublishVo>))
)]
#[debug_handler]
#[log_call]
pub async fn rollback_handler(
    headers: HeaderMap,
    Path(id): Path<u64>,
    Json(dto): Json<UiamGatewayRollbackDto>,
) -> Result<Json<Ro<UiamGatewayPublishVo>>, CtrlError> {
    let operator_id = get_current_user_id(&headers)?.0;
    let options = RollbackOptions {
        operator_id,
        confirm_restart: dto.confirm_restart,
    };

    let data = rollback(id, options).await?;
    let message = if data.skipped {
        format!("该版本的内容已在线上（v{}），未重复推送", data.version)
    } else {
        format!("已回滚，生成新版本 v{}", data.version)
    };
    Ok(Json(Ro::success(message).extra(Some(data))))
}

/// # 发布生效情况
///
/// 发布只代表「Consul KV 写成功」。真正生效与否要看每个副本的答复：它们各自把
/// 「正在服务的那一份配置摘要」写回配置中心，这里读回来与线上版本比对。
///
/// ## 路径参数
/// * `id` - 网关实例 ID
///
/// ## 返回值
/// * `Ro<UiamGatewayReceiptsVo>` - 汇总结论（`all` / `partial` / `none`）+ 逐副本明细
/// * 实例不存在返回 404
/// * Consul 读失败返回 500（`detail` 说明是读不到，不是没有）
///
/// ## 为什么不做成「发布后自动等生效」
///
/// 生效可能永远等不到（配置写错要人改、结构性变更要人等窗口重启），把等待挂在
/// 发布请求上会让一次 HTTP 请求阻塞几十秒然后给出一个仍然不确定的结论。
/// 发布照旧立即返回，生效情况由前端按需拉这个接口。
#[utoipa::path(
    get,
    path = "/uiam/gateway/receipts/{id}",
    params(("id" = u64, Path, description = "网关实例 ID")),
    responses((status = OK, body = Ro<UiamGatewayReceiptsVo>))
)]
#[debug_handler]
#[log_call]
pub async fn receipts_handler(
    Path(id): Path<u64>,
) -> Result<Json<Ro<UiamGatewayReceiptsVo>>, CtrlError> {
    let data = receipts(id).await?;
    let message = match data.summary.as_str() {
        "all" => format!("{} 个副本都在服务线上版本", data.instances.len()),
        "partial" => {
            let pending = data
                .instances
                .iter()
                .filter(|item| item.status != "applied")
                .count();
            format!("{} 个副本里有 {pending} 个还没生效", data.instances.len())
        }
        _ => "还没收到任何副本的回执".to_string(),
    };
    Ok(Json(Ro::success(message).extra(Some(data))))
}

/// # 批量发布
///
/// 一次发布多个网关实例。顺序是「**先全部预检，再逐个发布**」——预检有任何一项
/// 装不起来，整批都不动手：否则会出现「前两台发出去了、第三台根本起不来」的
/// 半成品状态，而 KV 没有事务能把它撤回来。
///
/// ## 请求体
/// * `UiamGatewayPublishBatchDto` - `ids`、`dryRun`、`force`、`confirmRestart`、
///   `remark`（本批统一备注，最多 200 字）
///
/// ## 请求头
/// * `X-User-Id` - 操作者 ID，记进每个实例的发布记录，必需
///
/// ## 返回值
/// * `Ro<UiamGatewayBatchPublishVo>` - 逐实例结论 + 汇总计数
/// * 有实例需要重启但没带 `confirmRestart` 返回 400，消息里列出是哪几台
///
/// `dryRun = true` 时列的是「会热更 / 会重启 / 已是最新 / 装不起来」，
/// 不写库也不写 KV，可以反复点。
#[utoipa::path(
    post,
    path = "/uiam/gateway/publish-batch",
    request_body = UiamGatewayPublishBatchDto,
    responses((status = OK, body = Ro<UiamGatewayBatchPublishVo>))
)]
#[debug_handler]
#[log_call]
pub async fn publish_batch_handler(
    headers: HeaderMap,
    Json(dto): Json<UiamGatewayPublishBatchDto>,
) -> Result<Json<Ro<UiamGatewayBatchPublishVo>>, CtrlError> {
    let operator_id = get_current_user_id(&headers)?.0;
    let options = BatchPublishOptions {
        operator_id,
        ids: dto.ids.into_iter().map(|id| id.value()).collect(),
        dry_run: dto.dry_run,
        force: dto.force,
        confirm_restart: dto.confirm_restart,
        allow_kv_drift: dto.allow_kv_drift,
        remark: dto.remark,
    };

    let data = publish_batch(options).await?;
    let message = if data.dry_run {
        let restart = data
            .items
            .iter()
            .filter(|item| item.status == "would-restart")
            .count();
        format!(
            "预检完成：{} 项可发布，{restart} 项需要重启，{} 项失败",
            data.items.len() - restart - data.failed as usize,
            data.failed
        )
    } else {
        format!(
            "已发布 {} 个，跳过 {} 个，失败 {} 个",
            data.published, data.skipped, data.failed
        )
    };
    Ok(Json(Ro::success(message).extra(Some(data))))
}
