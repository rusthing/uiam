//! # adm 用户上下文客户端
//!
//! 桌面布局要按角色选，而角色真源在 adm。这里只取两样东西：当前用户的角色
//! （按 adm 返回顺序，即 sort_order）与权限 URN。身份沿用浏览器 Cookie：
//! uiam-svr 只是透传，不解析、不缓存令牌。
//!
//! adm 不可达或未登录时返回 `None`，调用方回落到默认布局——桌面是看状态的地方，
//! 不能因为下游抖动就整屏打不开。

use arc_swap::ArcSwap;
use axum::http::header::{COOKIE, HeaderMap, HeaderName, HeaderValue};
use robotech::api::{Ro, RoResult};
use robotech::api_client::ApiClientConfig;
use reqwest::Method;
use robotech::micro_svc::FeignApiClient;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use hmac::{Hmac, Mac};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tracing::warn;

static ADM_CLIENT: LazyLock<ArcSwap<Option<Arc<FeignApiClient>>>> =
    LazyLock::new(|| ArcSwap::new(Arc::new(None)));
static BINDING_NONCE_SEQ: AtomicU64 = AtomicU64::new(0);

const BINDING_VALIDATE_PATH: &str = "/internal/app-credential/validate-bindings";

/// 与 adm 内部接口契约一致的最小应用绑定投影。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdmAppBinding {
    pub app_code: String,
    pub exists: bool,
    pub enabled: bool,
    pub adapter: Option<String>,
    pub open_mode: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BindingValidateRequest<'a> {
    app_codes: &'a [String],
}

/// 发布前批量校验 app_code。任何传输/配置失败都返回 Err，由发布流程 fail-closed。
pub async fn validate_app_bindings(
    app_codes: &[String],
) -> Result<Vec<AdmAppBinding>, String> {
    if app_codes.is_empty() {
        return Ok(Vec::new());
    }
    let secret = std::env::var("APP_CREDENTIAL_UIAM_KEY")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            // 滚动发布兼容：专用 key 尚未注入时暂用旧共享值；全量切换后移除。
            std::env::var("APP_CREDENTIAL_SERVICE_KEY")
                .ok()
                .filter(|value| !value.trim().is_empty())
        })
        .ok_or_else(|| "APP_CREDENTIAL_UIAM_KEY 未配置，无法校验桌面应用绑定".to_string())?;
    let guard = ADM_CLIENT.load();
    let client = guard
        .as_ref()
        .as_ref()
        .ok_or_else(|| "adm 客户端未配置（[api.adm]），无法校验桌面应用绑定".to_string())?;
    let body = serde_json::to_vec(&BindingValidateRequest { app_codes })
        .map_err(|error| format!("应用绑定请求序列化失败：{error}"))?;
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时钟异常".to_string())?
        .as_secs() as i64;
    let seq = BINDING_NONCE_SEQ.fetch_add(1, Ordering::Relaxed);
    let nonce = format!("uiam-{}-{timestamp}-{seq}", std::process::id());
    let body_hash = hex::encode(Sha256::digest(&body));
    let canonical = format!(
        "{timestamp}\n{nonce}\nPOST\n{BINDING_VALIDATE_PATH}\n{body_hash}"
    );
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes())
        .map_err(|_| "APP_CREDENTIAL_SERVICE_KEY 配置无效".to_string())?;
    mac.update(canonical.as_bytes());
    let signature = hex::encode(mac.finalize().into_bytes());
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-credential-timestamp",
        HeaderValue::from_str(&timestamp.to_string()).map_err(|_| "时间戳请求头无效".to_string())?,
    );
    headers.insert(
        "x-credential-nonce",
        HeaderValue::from_str(&nonce).map_err(|_| "nonce 请求头无效".to_string())?,
    );
    headers.insert(
        "x-credential-signature",
        HeaderValue::from_str(&signature).map_err(|_| "签名请求头无效".to_string())?,
    );
    let response: Ro<Vec<AdmAppBinding>> = client
        .request::<BindingValidateRequest, Vec<AdmAppBinding>>(
            Method::POST,
            BINDING_VALIDATE_PATH,
            None,
            Some(&BindingValidateRequest { app_codes }),
            Some(&headers),
        )
        .await
        .map_err(|error| format!("无法连接 adm 校验桌面应用绑定：{error}"))?;
    if response.result != RoResult::Success {
        return Err(format!(
            "adm 拒绝校验桌面应用绑定：{}",
            response.msg
        ));
    }
    response
        .extra
        .ok_or_else(|| "adm 未返回应用绑定校验结果".to_string())
}

/// # 初始化 adm 客户端
///
/// 每次 `setup` 调用都重建：首次启动与配置中心热更新走同一条路径，配置里的
/// 地址变了不必重启。没配 `[api.adm]` 时留空，查询会直接回落。
pub async fn setup_adm_client(config: &HashMap<String, ApiClientConfig>) {
    let Some(client_config) = config.get("adm") else {
        ADM_CLIENT.store(Arc::new(None));
        return;
    };
    let client = Arc::new(FeignApiClient::new(client_config.clone()).await);
    ADM_CLIENT.store(Arc::new(Some(client)));
}

/// # 当前用户的角色
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdmRoleRef {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub sort_order: i32,
}

/// # `/adm/auth/me` 的最小投影
///
/// 只取布局判定需要的字段，不把 adm 的整套 VO 复制到 uiam。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeProjection {
    #[serde(default)]
    roles: Vec<AdmRoleRef>,
    #[serde(default, alias = "permUrns")]
    perm_urns: Vec<String>,
}

/// # 当前用户的身份上下文
#[derive(Debug, Clone, Default)]
pub struct AdmUserContext {
    /// 按 adm 返回顺序排列（即角色 sort_order 升序）
    pub roles: Vec<AdmRoleRef>,
    pub perm_urns: Vec<String>,
}

impl AdmUserContext {
    /// 是否持有指定 URN。adm 只下发启用权限与启用 URN 的并集。
    pub fn has_urn(&self, urn: &str) -> bool {
        self.perm_urns.iter().any(|allowed| allowed == urn)
    }
}

/// # 读取当前用户上下文
///
/// 参数 `cookie` 是浏览器请求里原样的 Cookie 头；`user_id` 是网关注入（或本地
/// 开发模式）的当前用户。两者都透传：adm 非 dev 模式以可信的 `X-User-Id` 为准，
/// Cookie 保留给需要完整登录态的链路，不能因为本地免登录没有 Cookie 就无法鉴权。
pub async fn load_user_context(
    cookie: Option<&str>,
    user_id: Option<u64>,
) -> Option<AdmUserContext> {
    if cookie.is_none() && user_id.is_none() {
        return None;
    }
    let guard = ADM_CLIENT.load();
    let client = guard.as_ref().as_ref()?;

    let mut headers = HeaderMap::new();
    if let Some(cookie) = cookie {
        let value = HeaderValue::from_str(cookie).ok()?;
        headers.insert(COOKIE, value);
    }
    if let Some(user_id) = user_id {
        let value = HeaderValue::from_str(&user_id.to_string()).ok()?;
        headers.insert(
            HeaderName::from_static("x-user-id"),
            value,
        );
    }

    let response: Ro<MeProjection> = match client
        .request::<(), MeProjection>(Method::GET, "/adm/auth/me", None, None, Some(&headers))
        .await
    {
        Ok(response) => response,
        Err(err) => {
            warn!("查询 adm 当前用户失败，桌面使用默认布局：{err}");
            return None;
        }
    };
    if response.result != RoResult::Success {
        warn!(
            code = response.code.as_deref().unwrap_or(""),
            "adm 返回非成功状态，桌面使用默认布局：{}", response.msg
        );
        return None;
    }
    let me = response.extra?;
    Some(AdmUserContext {
        roles: me.roles,
        perm_urns: me.perm_urns,
    })
}

/// # 从请求头取出 Cookie
pub fn cookie_of(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(COOKIE)
        .and_then(|value| value.to_str().ok())
}
