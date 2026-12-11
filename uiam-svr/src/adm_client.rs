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
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use tracing::warn;

static ADM_CLIENT: LazyLock<ArcSwap<Option<Arc<FeignApiClient>>>> =
    LazyLock::new(|| ArcSwap::new(Arc::new(None)));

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
