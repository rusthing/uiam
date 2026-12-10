//! # 开放 API 调用日志消费
//!
//! gatex 把每次开放 API 调用的结果发到 Core NATS，这里订阅并落
//! `uiam_open_api_call_log`。日志允许丢，不启用 JetStream：网关不应该为了
//! 观测引入持久化与 ack 开销。
//!
//! ## 队列组
//!
//! 多副本 uiam 用同一个队列组订阅，同一条消息只会被一个副本处理，避免重复
//! 落库。Core NATS 本身是 at-most-once，这里不做幂等去重。

use robotech::mq::nats::NatsError;
use robotech::mq::nats::{NATS_CONFIG_KEY, NatsConfig, setup_nats_client, subscribe};
use std::collections::HashMap;
use std::sync::Mutex;
use tokio::task::JoinHandle;
use tracing::{info, warn};
use uiam_api::vo::OpenApiCallLogReport;

/// 与 gatex `open-api.call-log-subject` 的默认值保持一致。
const CALL_LOG_SUBJECT: &str = "uiam.openapi.calllog";
/// 队列组：同一集群内的 uiam 副本分摊消息。
const CALL_LOG_QUEUE: &str = "uiam-open-api-call-log";

/// gatex 上报调用日志所需的 NATS 连接参数。
///
/// 生产 NATS 开了鉴权，而 gatex 的配置由 uiam 渲染，所以把这里的
/// `[nats]`（地址、用户、密码）原样带给 gatex；gatex 不反向查询 uiam。
static GATEX_NATS: std::sync::RwLock<(String, Option<String>, Option<String>)> =
    std::sync::RwLock::new((String::new(), None, None));

/// 供渲染层读取的 gatex NATS 参数；未配置时地址为空，由 gatex 用自己的默认值。
pub fn gatex_nats_params() -> (String, Option<String>, Option<String>) {
    GATEX_NATS
        .read()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

static SUBSCRIBE_HANDLE: Mutex<Option<std::sync::Arc<JoinHandle<()>>>> = Mutex::new(None);

/// # 初始化 NATS 并订阅调用日志
///
/// ## 参数
/// - `nats`：应用配置里的 `[nats]` 段；为 `None` 时直接返回
/// - `changed`：本次热更新的键集合；首次启动为 `None`
///
/// ## 说明
/// NATS 连不上时只告警，不让服务起不来——调用日志不是核心链路。配置变更后
/// 会重新连接并重新订阅，旧订阅先 abort，避免同一进程出现两个消费者。
pub async fn setup(
    nats: &Option<NatsConfig>,
    changed: &Option<HashMap<String, config::Value>>,
) -> anyhow::Result<()> {
    let Some(config) = nats else {
        return Ok(());
    };
    if let Ok(mut guard) = GATEX_NATS.write() {
        *guard = (
            config.servers.first().cloned().unwrap_or_default(),
            config.user.clone(),
            config.password.clone(),
        );
    }
    let should_subscribe = changed
        .as_ref()
        .map(|keys| keys.keys().any(|key| key.starts_with(NATS_CONFIG_KEY)))
        .unwrap_or(true);

    // 初始连接不无限重试：NATS 暂时不可用时让服务继续启动，下次热更新再试。
    let mut connect_config = config.clone();
    if connect_config.retry_on_initial_connect.is_none() {
        connect_config.retry_on_initial_connect = Some(false);
    }
    if let Err(error) = setup_nats_client(connect_config, changed).await {
        warn!("NATS 连接失败，开放 API 调用日志暂不可用：{error}");
        return Ok(());
    }
    if !should_subscribe {
        return Ok(());
    }

    if let Some(handle) = SUBSCRIBE_HANDLE.lock().unwrap().take() {
        handle.abort();
    }

    let handle = subscribe(
        CALL_LOG_SUBJECT,
        Some(CALL_LOG_QUEUE),
        None,
        None,
        |message| async move {
            match serde_json::from_slice::<OpenApiCallLogReport>(&message.payload) {
                Ok(report) => crate::svc::insert_call_log(report)
                    .await
                    .map_err(|error| NatsError::Subscribe(format!("调用日志落库失败: {error}"))),
                Err(error) => {
                    // 坏消息直接丢弃：反复重试同一条脏数据只会堵住消费循环。
                    warn!("开放 API 调用日志不是合法 JSON，已丢弃：{error}");
                    Ok(())
                }
            }
        },
    )
    .await?;

    *SUBSCRIBE_HANDLE.lock().unwrap() = Some(handle);
    info!("已订阅开放 API 调用日志 [{CALL_LOG_SUBJECT}]（队列组 {CALL_LOG_QUEUE}）");
    Ok(())
}
