//! # 渲染输入与可序列化镜像
//!
//! 数据库里存的是「结构化列 + JSON 文本列」的混合形态，gatex 要的是
//! `AppConfig`。这一层负责把前者翻译成后者，并保留一个可以序列化的镜像
//! [`RenderableAppConfig`]。
//!
//! ## 为什么不直接序列化 `AppConfig`
//!
//! `gatex_svr::config::AppConfig` 只派生了 `Deserialize`——它是「读配置」用的，
//! 从来没打算被写回去。给它补 `Serialize` 会把「配置的书写格式」变成 gatex 的
//! 公开契约（改一个字段顺序就影响所有管理面），所以这里另立一个镜像结构，
//! 字段名与 serde 属性逐一对齐，**只多不少**。
//!
//! 镜像结构是「单向」的：只用来 `toml::to_string_pretty`，读回来一律走
//! `toml::from_str::<AppConfig>`。这样即便两边哪天有细微不一致，也会在
//! 自检那一步立刻暴露，而不是悄悄产出一份网关读不懂的 TOML。

use crate::render::RenderError;
use gatex_svr::config::{
    AuthConfig, BalancerConfig, ListenerAddrConfig, ListenerConfig, LogConfig, OpenApiConfig,
    OpsConfig, ResponseFilterConfig, RouteConfig, RouteLimitConfig, RouteMatcherConfig,
    RouteTimeoutConfig, StaticConfig, TcpListenerConfig, TcpRouteConfig, TcpRouteMatcherConfig,
    UpstreamErrorConfig,
};
use robotech::web::route_policy::AccessPolicy;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use uiam_api::dic::ListenerKind;
use uiam_api::dto::is_valid_app_code;
use uiam_api::vo::{
    UiamGatewayBalancerVo, UiamGatewayListenerVo, UiamGatewayRouteVo, UiamGatewayVo,
    UiamOpenApiRouteVo,
};

/// 透传模式渲染时写进配置的原因。
///
/// gatex 要求 `pass-identity-headers = true` 必须同时给出原因与到期时间
/// （防止「以为透传了、实际没有」和「临时口子变成永久后门」），缺一个就装配报错。
const PASS_IDENTITY_REASON: &str = "uiam 管理面配置：透传客户端 X-User-Id（Java 旧应用迁移）";

/// 透传模式的默认到期时间：2030-01-01 00:00:00 UTC。
///
/// 到期后网关自动恢复剥离，不需要运维改配置或发版；要续期就改这里重新发布，
/// 让「临时」这件事在代码里也留下痕迹。
const PASS_IDENTITY_EXPIRES_MS: i64 = 1_893_456_000_000;

/// # 渲染输入
///
/// 一个网关实例的整棵子树，**已经按实例过滤好**。渲染器不查库：它只做纯函数
/// 变换，这样可以在测试里直接构造数据，也不会因为读库时机不同渲染出不同结果。
#[derive(Debug, Clone)]
pub struct RenderInput {
    /// 实例本身（提供 `extra_toml` / `ops_json` / `static_json` / `upstream_error_json`）
    pub gateway: UiamGatewayVo,
    /// 该实例下的全部监听器（含停用的，由渲染器按 `enabled` 过滤）
    pub listeners: Vec<UiamGatewayListenerVo>,
    /// 该实例下的全部路由（含停用的）。可以混着不同监听器的路由，
    /// 渲染器按 `listener_id` 分组；不属于本批监听器的路由会被忽略
    pub routes: Vec<UiamGatewayRouteVo>,
    /// 独立维护的开放 API 路由（含停用的）。渲染时合成
    /// `access-policy = "api"` 的 HTTP 路由，排在普通路由之后
    pub api_routes: Vec<UiamOpenApiRouteVo>,
    /// 该实例下的全部负载均衡器（含停用的）
    pub balancers: Vec<UiamGatewayBalancerVo>,
    /// 开放 API 授权与限流；None = 没有结构化配置，允许 extra_toml 补该段。
    pub open_api: Option<OpenApiConfig>,
}

/// # 渲染中间产物
///
/// `app` 是待序列化的镜像；`warnings` 是「能发布但值得提醒」的问题，
/// 与试装配给出的告警合并后一起返回给调用方。
#[derive(Debug, Clone)]
pub struct PreparedConfig {
    /// 可序列化的配置镜像
    pub app: RenderableAppConfig,
    /// 渲染阶段产生的告警
    pub warnings: Vec<String>,
}

/// # 配置镜像（只用于序列化成 TOML）
///
/// 与 `gatex_svr::config::AppConfig` 的字段一一对应，区别只有两处：
///
/// 1. `balancers` 用 `BTreeMap` 而不是 `HashMap`——顺序必须确定，否则同一份数据
///    每次渲染出的字节流不同，`checksum` 就不稳定，「内容没变不重复推」失效。
/// 2. 可选的顶层段用 `Option` + `skip_serializing_if`——库里的列是 `null` 时
///    不写进 TOML，让 gatex 用它自己的默认值。写死默认值等于把 gatex 的默认值
///    冻结在 uiam 里，上游改了默认值这边不会跟。
///
/// `pingora-conf` 不在这里：它无法结构化，只能整段放在实例的 `extra_toml` 里。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "kebab-case")]
pub struct RenderableAppConfig {
    /// HTTP 监听器
    pub listeners: Vec<ListenerConfig>,
    /// TCP 监听器
    pub tcp_listeners: Vec<TcpListenerConfig>,
    /// 负载均衡器（按名字排序，保证渲染稳定）
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub balancers: BTreeMap<String, BalancerConfig>,
    /// 静态资源
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r#static: Option<StaticConfig>,
    /// 上游错误策略
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_error: Option<UpstreamErrorConfig>,
    /// 运维端点
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ops: Option<OpsConfig>,
    /// 请求侧认证（`[auth]`）
    ///
    /// null 时不写这一段：老实例的 `[auth]` 还在 extra_toml 里，不能重复渲染。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<AuthConfig>,
    /// 旧开放 API 授权与限流（`[open-api]`）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_api: Option<OpenApiConfig>,
}

impl RenderInput {
    /// # 把数据库形态翻译成配置镜像
    ///
    /// ## 参数
    /// 无（读 `self`）
    ///
    /// ## 返回值
    /// [`PreparedConfig`]：镜像 + 渲染期告警
    ///
    /// ## 错误
    /// - [`RenderError::InvalidJson`]：某个 JSON 列反序列化失败，错误里带实体名与行 id
    ///
    /// ## 行为
    /// - 停用的监听器 / 路由 / 负载均衡器不参与渲染，并各产生一条告警
    /// - 监听器按 `(sort_no, id)` 排序，路由同理——顺序即语义，且必须确定
    /// - TCP 监听器的路由忽略 `matcher_json`：`TcpRouteMatcherConfig` 只有一个
    ///   `Default` 变体，没有可选项。**上游若新增 TCP 匹配器，这里必须跟着改**
    pub fn to_renderable(&self) -> Result<PreparedConfig, RenderError> {
        let mut warnings = Vec::new();

        // ---- 监听器：过滤停用 + 排序 ----
        let mut listeners: Vec<&UiamGatewayListenerVo> = Vec::new();
        for listener in &self.listeners {
            if listener.enabled {
                listeners.push(listener);
            } else {
                warnings.push(format!(
                    "监听器 #{}（{}）已停用，不参与渲染",
                    listener.id,
                    kind_label(listener.kind)
                ));
            }
        }
        listeners.sort_by_key(|l| (l.sort_no, l.id.0));

        // ---- 路由：按监听器分组，组内过滤停用 + 排序 ----
        //
        // 开放 API 路由独立成表，这里把它们合成普通路由再走同一套渲染逻辑：
        // - 匹配条件是 `METHOD:src_uri` 的前缀
        // - 目标只表达主机，路径/方法与 is_body 进 `api`
        // - 排序号加 1000，确保普通路由先匹配
        let http_listener_ids: BTreeSet<u64> = self
            .listeners
            .iter()
            .filter(|listener| listener.kind == ListenerKind::Http)
            .map(|listener| listener.id.0)
            .collect();
        let mut synthesized_routes: Vec<UiamGatewayRouteVo> = Vec::new();
        for api in &self.api_routes {
            if !api.enabled {
                warnings.push(format!(
                    "开放 API 路由 #{}（{}）已停用，不参与渲染",
                    api.id, api.name
                ));
                continue;
            }
            if !http_listener_ids.contains(&api.listener_id.0) {
                warnings.push(format!(
                    "开放 API 路由 #{}（{}）挂在不存在的 HTTP 监听器 #{} 上，已忽略",
                    api.id, api.name, api.listener_id
                ));
                continue;
            }
            synthesized_routes.push(synthesize_api_route(api));
        }

        let mut routes_by_listener: BTreeMap<u64, Vec<&UiamGatewayRouteVo>> = BTreeMap::new();
        for route in self.routes.iter().chain(synthesized_routes.iter()) {
            if !route.enabled {
                warnings.push(format!("路由 #{}（{}）已停用，不参与渲染", route.id, route.name));
                continue;
            }
            routes_by_listener
                .entry(route.listener_id.0)
                .or_default()
                .push(route);
        }
        for routes in routes_by_listener.values_mut() {
            routes.sort_by_key(|r| (r.sort_no, r.id.0));
        }

        // ---- 逐个监听器装配 ----
        let mut http_listeners = Vec::new();
        let mut tcp_listeners = Vec::new();
        for listener in listeners {
            let mut default_routes = 0usize;
            let addrs: Vec<ListenerAddrConfig> = parse_json(
                &listener.addrs_json,
                "listener",
                listener.id.0,
                "addrs_json",
            )?;
            let routes = routes_by_listener
                .remove(&listener.id.0)
                .unwrap_or_default();

            match listener.kind {
                ListenerKind::Http => {
                    // 先把全部匹配器解析出来，再看通配里哪些服务已被专属路由接管
                    let mut parsed = Vec::with_capacity(routes.len());
                    for route in &routes {
                        let matcher: RouteMatcherConfig =
                            parse_json(&route.matcher_json, "route", route.id.0, "matcher_json")?;
                        parsed.push((route, matcher));
                    }
                    let owned = dedicated_prefixes(&parsed);

                    let mut http_routes = Vec::with_capacity(parsed.len());
                    for (route, mut matcher) in parsed {
                        let app_code = normalize_app_code(route.app_code.as_deref()).map_err(|reason| {
                            RenderError::Validate(format!(
                                "路由 #{}（{}）的桌面应用认证绑定无效：{reason}",
                                route.id, route.name
                            ))
                        })?;
                        if let RouteMatcherConfig::Service { svc_name } = &mut matcher {
                            let before = svc_name.len();
                            svc_name.retain(|svc| !owned.contains(&format!("/{svc}")));
                            if svc_name.len() != before {
                                warnings.push(format!(
                                    "监听器 #{}：路由 #{}（{}）的 Service 通配里有 {} 已单独配置了 \
                                     专属路由，已从通配中剔除——通配会降级成同长的 /<svc> 前缀，\
                                     与专属路由等长，谁排前面谁生效，拖一下顺序认证就静默失效",
                                    listener.id,
                                    route.id,
                                    route.name,
                                    before - svc_name.len()
                                ));
                            }
                            if svc_name.is_empty() {
                                return Err(RenderError::Validate(format!(
                                    "监听器 #{}：路由 #{}（{}）的 Service 通配里已没有任何服务",
                                    listener.id, route.id, route.name
                                )));
                            }
                        }
                        // 身份模式：管理面三档 → gatex 的 (pass-identity-*, optional-auth)。
                        // - `inherit`：什么都不写，随实例 `[auth] pass-identity-default`
                        // - `passthrough`：显式保留客户端 `X-User-Id`（Java 旧应用）
                        // - `optional`：先剥再认，认不出用兜底账号（Rust 新应用）
                        //
                        // `optional` 必须同时写 `pass-identity-headers = false`：实例级
                        // 默认打开透传时（svr02 就是），不显式关掉的话网关会走透传分支，
                        // 可选认证永远不执行——配置看着对，行为完全是另一回事。
                        let identity_mode = route
                            .identity_mode
                            .as_deref()
                            .map(str::trim)
                            .filter(|value| !value.is_empty())
                            .unwrap_or("inherit");
                        let (
                            pass_identity_headers,
                            pass_identity_reason,
                            pass_identity_expires_ms,
                            optional_auth,
                        ) = match identity_mode {
                            "inherit" => (None, None, None, None),
                            "passthrough" => (
                                Some(true),
                                Some(PASS_IDENTITY_REASON.to_string()),
                                Some(PASS_IDENTITY_EXPIRES_MS),
                                None,
                            ),
                            "optional" => (Some(false), None, None, Some(true)),
                            other => {
                                return Err(RenderError::Validate(format!(
                                    "路由 #{}（{}）的身份模式非法：{other}，\
                                     只支持 inherit / passthrough / optional",
                                    route.id, route.name
                                )));
                            }
                        };
                        if optional_auth.is_some() && route.auth == Some(true) {
                            return Err(RenderError::Validate(format!(
                                "路由 #{}（{}）不能同时要求认证并开启可选认证：\
                                 要求认证的路由本来就「必须登录」，再挂兜底等于把它降级成 public",
                                route.id, route.name
                            )));
                        }
                        http_routes.push(RouteConfig {
                            matcher,
                            to: parse_json(&route.to_json, "route", route.id.0, "to_json")?,
                            log: parse_opt_json::<LogConfig>(
                                &route.log_json,
                                "route",
                                route.id.0,
                                "log_json",
                            )?
                            .unwrap_or_default(),
                            filters: parse_opt_json::<ResponseFilterConfig>(
                                &route.filters_json,
                                "route",
                                route.id.0,
                                "filters_json",
                            )?,
                            // 访问策略：管理面这里只有一个布尔「要不要认证」，网关那边是
                            // 五档。三态映射，语义对齐 gatex 对旧 `auth` 的定义：
                            // - `Some(true)`  → `authz`（验签 + 按 `authz-mode` 判权）
                            // - `Some(false)` → `public`（显式开口子，压过实例默认）
                            // - `None`        → 不写，随实例 `[auth] default-access-policy`
                            //
                            // 为什么不映射成 `authn`：`authz-mode` 试点跑完会切 `enforce`，
                            // 旧 `auth = true` 的路由届时是要判权的；映射成 `authn` 等于
                            // 在那一天悄悄把它们降级成「只要求登录」。要 `authn` 这一档得
                            // 等管理面真的把五档做出来，而不是在这里猜。
                            access_policy: if route.api_json.as_deref().is_some_and(|v| !v.trim().is_empty()) {
                                Some(AccessPolicy::Api)
                            } else {
                                match route.auth {
                                    Some(true) => Some(AccessPolicy::Authz),
                                    Some(false) => Some(AccessPolicy::Public),
                                    None => None,
                                }
                            },
                            // 不再写已废弃的 `auth`：两种写法同时出现虽然网关按
                            // 「`access-policy` 优先」处理，但配置里留两个互相表达的键，
                            // 迟早有人只改其中一个，然后「看着改对了、实际没变」。
                            auth: None,
                            // 身份头透传三态：由路由的 `identity_mode` 决定，
                            // 空 = 不写，让 gatex 沿用实例级默认。
                            pass_identity_headers,
                            pass_identity_reason,
                            pass_identity_expires_ms,
                            optional_auth,
                            // 超时与限流：库里为 null 就不写，让 gatex 用全局默认值。
                            // 写死默认值等于把 gatex 的默认值冻结在管理面里。
                            timeout: parse_opt_json::<RouteTimeoutConfig>(
                                &route.timeout_json,
                                "route",
                                route.id.0,
                                "timeout_json",
                            )?,
                            limit: parse_opt_json::<RouteLimitConfig>(
                                &route.limit_json,
                                "route",
                                route.id.0,
                                "limit_json",
                            )?,
                            api: parse_opt_json::<gatex_svr::config::OpenApiRouteConfig>(
                                &route.api_json,
                                "route",
                                route.id.0,
                                "api_json",
                            )?,
                            app_code,
                        });
                    }
                    http_listeners.push(ListenerConfig {
                        addrs,
                        routes: http_routes,
                    });
                }
                ListenerKind::Tcp => {
                    let mut tcp_routes = Vec::with_capacity(routes.len());
                    for route in routes {
                        if normalize_app_code(route.app_code.as_deref())?.is_some() {
                            return Err(RenderError::Validate(format!(
                                "路由 #{}（{}）绑定了桌面应用，但 TCP 路由不支持 HTTP 应用认证；请清空绑定",
                                route.id, route.name
                            )));
                        }
                        let matcher = tcp_matcher(route, &mut warnings);
                        if matches!(matcher, TcpRouteMatcherConfig::Default) {
                            default_routes += 1;
                            if default_routes > 1 {
                                warnings.push(format!(
                                    "TCP 监听器#{} 下有多条 Default 匹配的路由（含 #{}），\
                                     只有第一条会生效——TCP 只能按连接顺序匹配，无法按内容分流",
                                    listener.id, route.id
                                ));
                            }
                        }
                        tcp_routes.push(TcpRouteConfig {
                            matcher,
                            to: parse_json(&route.to_json, "route", route.id.0, "to_json")?,
                        });
                    }
                    tcp_listeners.push(TcpListenerConfig {
                        addrs,
                        routes: tcp_routes,
                    });
                }
            }
        }

        // ---- 负载均衡器：实例级全局 map ----
        let mut balancers = BTreeMap::new();
        for balancer in &self.balancers {
            if !balancer.enabled {
                warnings.push(format!(
                    "负载均衡器 {}（#{}）已停用，不参与渲染",
                    balancer.name, balancer.id
                ));
                continue;
            }
            let config: BalancerConfig =
                parse_json(&balancer.config_json, "balancer", balancer.id.0, "config_json")?;
            if balancers.insert(balancer.name.clone(), config).is_some() {
                // 唯一约束 `(gateway_id, name)` 应该已经拦住，走到这里说明数据被绕过写进来了
                warnings.push(format!(
                    "负载均衡器 {} 出现重名，后一条覆盖了前一条",
                    balancer.name
                ));
            }
        }

        // ---- 开放 API：全局参数 + 启用中的授权与规则 ----
        let open_api_base: Option<OpenApiConfig> = parse_opt_json(
            &self.gateway.open_api_json,
            "gateway",
            self.gateway.id.0,
            "open_api_json",
        )?;
        let open_api = match open_api_base.or_else(|| self.open_api.clone()) {
            None => None,
            Some(mut config) => {
            // 子表是授权/规则的真源，覆盖 JSON 中同名字段，避免两处维护。
            if let Some(children) = self.open_api.as_ref() {
                config.credentials = children.credentials.clone();
                config.flow_rules = children.flow_rules.clone();
            }
            config = config.normalized();
            let skipped_credentials = config.credentials.iter().filter(|c| !c.enabled).count();
            let skipped_rules = config.flow_rules.iter().filter(|r| !r.enabled).count();
            if skipped_credentials > 0 {
                warnings.push(format!(
                    "开放 API：{skipped_credentials} 条停用授权不参与渲染"
                ));
            }
            if skipped_rules > 0 {
                warnings.push(format!("开放 API：{skipped_rules} 条停用限流规则不参与渲染"));
            }
                config.credentials.retain(|c| c.enabled);
                config.flow_rules.retain(|r| r.enabled);
                Some(config)
            }
        };

        // ---- 实例级可选段 ----
        let ops: Option<OpsConfig> =
            parse_opt_json(&self.gateway.ops_json, "gateway", self.gateway.id.0, "ops_json")?;
        let r#static: Option<StaticConfig> = parse_opt_json(
            &self.gateway.static_json,
            "gateway",
            self.gateway.id.0,
            "static_json",
        )?;
        let upstream_error: Option<UpstreamErrorConfig> = parse_opt_json(
            &self.gateway.upstream_error_json,
            "gateway",
            self.gateway.id.0,
            "upstream_error_json",
        )?;
        let auth: Option<AuthConfig> = parse_opt_json(
            &self.gateway.auth_json,
            "gateway",
            self.gateway.id.0,
            "auth_json",
        )?;

        Ok(PreparedConfig {
            app: RenderableAppConfig {
                listeners: http_listeners,
                tcp_listeners,
                balancers,
                r#static,
                upstream_error,
                ops,
                auth,
                open_api,
            },
            warnings,
        })
    }
}

/// # 把独立维护的开放 API 路由合成为网关路由
///
/// 渲染层面不区分「来自哪张表」：合成一条 `Exact METHOD:src_uri` +
/// `Host dest_addr` + `api` 协议配置的路由，后续与普通路由走完全相同的
/// 过滤、排序、服务通配剔除与自检。
///
/// 用 `Exact` 而不是 `Prefix`：旧 `ADM_API_ROUTE` 一条路由就是一个固定接口，
/// 前缀匹配会把同前缀的子路径也接进来。目标 URI 用 `Replace src→dest`，
/// 与旧配置保持同形。
///
/// 排序号加 1000：普通路由先匹配，避免一条通用的 `/` 前缀把开放 API 挡住，
/// 也避免开放 API 路由挤占普通路由的优先级。
fn synthesize_api_route(api: &UiamOpenApiRouteVo) -> UiamGatewayRouteVo {
    let method = api.src_method.trim().to_ascii_uppercase();
    let src_uri = api.src_uri.trim();
    let dest_uri = api.dest_uri.trim();
    let urn = format!("{}:{}", method, src_uri);
    let matcher_json = serde_json::json!({
        "type": "Exact",
        "urn": [urn],
    })
    .to_string();
    // 源和上游路径相同时用 Keep，否则用 Replace；导入拆分按同一规则还原。
    let uri = if src_uri == dest_uri {
        serde_json::json!({ "type": "Keep" })
    } else {
        serde_json::json!({ "type": "Replace", "from": src_uri, "to": dest_uri })
    };
    let to_json = serde_json::json!({
        "type": "Host",
        "addr": api.dest_addr.trim(),
        "uri": uri,
        "preserve-host": true,
    })
    .to_string();
    let api_json = serde_json::json!({
        "dest-method": api.dest_method.trim().to_ascii_uppercase(),
        "dest-uri": dest_uri,
        "is-body": api.is_body,
    })
    .to_string();

    UiamGatewayRouteVo {
        id: api.id,
        listener_id: api.listener_id,
        sort_no: 1000i32.saturating_add(api.sort_order),
        name: api.name.clone(),
        matcher_json,
        to_json,
        log_json: None,
        filters_json: None,
        timeout_json: None,
        limit_json: None,
        api_json: Some(api_json),
        app_code: None,
        // 开放 API 是机器身份通道，不参与用户身份头处理。
        identity_mode: None,
        auth: None,
        enabled: true,
        creater_id: 0u64.into(),
        create_ms: 0u64.into(),
        updater_id: 0u64.into(),
        update_ms: 0u64.into(),
    }
}

/// # 同一监听器里已被「专属路由」接管的路径前缀
///
/// `Service` 匹配器在 gatex 装配时会降级成 `/<svc>` 前缀路由（无 host、无方法）。
/// 要是同一个服务又手写了一条 `Prefix /<svc>`，两条前缀**等长**；gatex 按长度降序后
/// 用稳定排序，等长之间谁排前面谁生效。于是「专属路由要认证、通配不认证」这种
/// 常见写法，全靠专属路由排在通配前面才成立——管理面拖一下顺序，认证就静默失效，
/// `/health` 仍报 ok。
///
/// 所以渲染时直接认输：无 host、无方法的 `Prefix` / `Exact` 路由占住的前缀，
/// 不许再出现在 `Service` 通配里。比较用原样字符串，与 gatex 的降级形式
/// `format!("/{svc_name}")` 一致，不做归一化——归一化规则两边不一致反而会漏。
fn dedicated_prefixes(parsed: &[(&&UiamGatewayRouteVo, RouteMatcherConfig)]) -> BTreeSet<String> {
    let mut owned = BTreeSet::new();
    for (_, matcher) in parsed {
        let urn = match matcher {
            RouteMatcherConfig::Prefix { addr: None, urn }
            | RouteMatcherConfig::Exact { addr: None, urn }
                if urn.iter().all(|u| u.method.is_none()) =>
            {
                urn
            }
            _ => continue,
        };
        owned.extend(urn.iter().map(|u| u.url.clone()));
    }
    owned
}

/// # 解析 TCP 路由的匹配器
///
/// `TcpRouteMatcherConfig` 只有一个 `Default` 变体——TCP 层看不到 HTTP 头，
/// 没有可匹配的内容，只能在连接进来时按顺序试。所以 `matcher_json` 实际上
/// 没有可选项。
///
/// ## 为什么还要解析一次
///
/// 前端复用了同一套路由表单，用户完全可能在 TCP 路由上填一个 `Regex`。
/// 早期实现直接取默认值，结果是**填了正则被静默变成 Default**，界面上看着
/// 配了、实际没生效。现在改成：能解析就用，解析不了就告警后降级，
/// 让用户看见「你配的这个在 TCP 上无效」。
///
/// 空串、`{}`、`null` 视为「没配」，不告警——这是表单留空的正常形态。
fn tcp_matcher(
    route: &UiamGatewayRouteVo,
    warnings: &mut Vec<String>,
) -> TcpRouteMatcherConfig {
    let raw = route.matcher_json.trim();
    if raw.is_empty() || raw == "{}" || raw == "null" {
        return TcpRouteMatcherConfig::default();
    }
    match serde_json::from_str::<TcpRouteMatcherConfig>(raw) {
        Ok(matcher) => matcher,
        Err(err) => {
            warnings.push(format!(
                "路由#{}（{}）的匹配条件在 TCP 监听器上无效（{err}），已按 Default 处理",
                route.id, route.name
            ));
            TcpRouteMatcherConfig::default()
        }
    }
}

/// 校验并归一化路由的应用编码；空白等同于未绑定。
pub fn normalize_app_code(raw: Option<&str>) -> Result<Option<String>, RenderError> {
    match raw.map(str::trim) {
        None | Some("") => Ok(None),
        Some(code) if is_valid_app_code(code) =>
        {
            Ok(Some(code.to_string()))
        }
        Some(_) => Err(RenderError::Validate(
            "app_code 只能包含小写字母、数字和连字符，长度为 1~50".to_string(),
        )),
    }
}

/// 反序列化一个必填的 JSON 列
fn parse_json<T: serde::de::DeserializeOwned>(
    raw: &str,
    entity: &'static str,
    id: u64,
    column: &'static str,
) -> Result<T, RenderError> {
    serde_json::from_str(raw).map_err(|source| RenderError::InvalidJson {
        entity,
        id,
        column,
        source,
    })
}

/// 反序列化一个可选的 JSON 列
///
/// 空串与全空白都当作「没配置」。库里理论上只会有 `NULL`，但手写 SQL 或
/// 前端留空都可能塞进 `''`，一律按未配置处理，避免因为一个空串让整次发布失败。
fn parse_opt_json<T: serde::de::DeserializeOwned>(
    raw: &Option<String>,
    entity: &'static str,
    id: u64,
    column: &'static str,
) -> Result<Option<T>, RenderError> {
    match raw.as_deref().map(str::trim) {
        None | Some("") => Ok(None),
        Some(text) => parse_json(text, entity, id, column).map(Some),
    }
}

/// 监听器类型的中文标签，只用于告警文本
fn kind_label(kind: ListenerKind) -> &'static str {
    match kind {
        ListenerKind::Http => "HTTP",
        ListenerKind::Tcp => "TCP",
    }
}
