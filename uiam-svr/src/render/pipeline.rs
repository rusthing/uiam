//! # 渲染流水线
//!
//! 一次渲染要连续回答四个问题，任何一个答不上来都不允许发布：
//!
//! 1. **结构化部分能序列化吗** → [`RenderInput::to_renderable`]
//! 2. **`extra_toml` 合并进去还合法吗** → `toml::Table` 合并 + 重新序列化
//! 3. **渲染结果自己读得回来吗** → `toml::from_str::<AppConfig>` 自检
//! 4. **网关装得起来吗** → [`validate_app_config`] 试装配
//!
//! 第五件事不是「能不能发」而是「发出去要不要重启」：拿上一版发布记录的
//! `content` 跟本次结果做 [`structural_change`] 比对。它**不是错误**——
//! 结论要交给调用方去提示用户，不能在这里静默拦掉。

use crate::render::{RenderError, RenderInput};
use gatex_svr::config::{AppConfig, structural_change};
use gatex_svr::gatex::{ValidateReport, validate_app_config};
use sha2::{Digest, Sha256};

/// # 上一版发布记录
///
/// 只需要 `content` 与 `id`：`content` 用来做结构比对，`id` 只用于错误信息
/// 定位（「上一版是哪一条读不懂」）。
#[derive(Debug, Clone)]
pub struct PreviousRelease {
    /// 发布记录 id
    pub id: u64,
    /// 渲染出的完整 TOML
    pub content: String,
}

/// # 渲染结果
///
/// 已经过自检与试装配，可以直接落库、可以直接 PUT 到 Consul KV。
#[derive(Debug, Clone)]
pub struct RenderedConfig {
    /// 最终 TOML 文本（结构化部分 + `extra_toml` 合并后）
    pub toml: String,
    /// `sha256(toml)` 的十六进制串
    pub checksum: String,
    /// 从 `toml` 反解析回来的配置，供后续比对与推演使用
    ///
    /// 不是「另外算一份」——它就是 `toml` 这个字符串解析出来的东西，
    /// 所以拿它做判断与网关读 KV 得到的结果完全一致。
    pub app_config: AppConfig,
    /// 试装配报告（监听器/路由/LB 数量 + 告警）
    pub report: ValidateReport,
    /// 结构性变更说明：`Some` 表示这次发布**需要重启网关**才能生效
    pub structural_change: Option<String>,
    /// 全部告警：渲染期告警 + `extra_toml` 被忽略的键 + 试装配告警
    pub warnings: Vec<String>,
}

/// # 渲染一份可发布的配置
///
/// ## 参数
/// - `input`：一个实例的整棵子树
/// - `previous`：上一版发布记录；首次发布传 `None`（不做结构比对，
///   `structural_change` 为 `None`——首版总是要重启的，调用方按「首次发布」处理即可）
///
/// ## 返回值
/// [`RenderedConfig`]：TOML 文本、摘要、解析结果、试装配报告、结构变更说明、告警
///
/// ## 错误
/// - [`RenderError::InvalidJson`]：某个 JSON 列不是合法配置
/// - [`RenderError::ExtraToml`]：实例的高级配置不是合法 TOML
/// - [`RenderError::SelfCheck`]：渲染器自检失败（bug）
/// - [`RenderError::Validate`]：这份配置网关装不起来
/// - [`RenderError::PreviousContent`]：上一版发布记录的内容坏了
///
/// ## 关于 `extra_toml` 只补缺失的键
///
/// 结构化字段（`listeners` / `tcp-listeners` / `balancers` / `static` / `ops` /
/// `upstream-error`）由数据库渲染，`extra_toml` 只能补**顶层键不存在**的部分。
/// 这样「界面上的监听器列表」和「KV 里的 listeners」永远是同一份东西——
/// 否则用户在高级配置里手写一段 `listeners` 就能把界面上的配置整段盖掉，
/// 而且下次发布又会被渲染结果顶回去，两边来回打架。
///
/// 被忽略的键不会静默丢弃，会进 `warnings`。
pub fn render(
    input: &RenderInput,
    previous: Option<&PreviousRelease>,
) -> Result<RenderedConfig, RenderError> {
    let prepared = input.to_renderable()?;
    let mut warnings = prepared.warnings;

    // ---- 一、结构化部分 → TOML ----
    let base_toml = toml::to_string_pretty(&prepared.app)?;

    // ---- 二、合并 extra_toml（只补缺失的顶层键）----
    let merged_toml = merge_extra_toml(
        &base_toml,
        input.gateway.extra_toml.as_deref(),
        &input.gateway.code,
        &mut warnings,
    )?;

    // ---- 三、自检：自己渲染的东西自己读得回来 ----
    let app_config: AppConfig = toml::from_str(&merged_toml)
        .map_err(|source| RenderError::SelfCheck { source })?;

    // ---- 三·五、认证配置矛盾要在发布前拦住 ----
    // 路由写了要认证（或实例默认要认证）却没有公钥时，网关只能对每个请求
    // 返回 503 auth_not_configured。与其上线后才发现，不如在这里直接拒绝发布。
    let any_requires_auth = input.routes.iter().any(|route| {
        route.enabled
            && route.api_json.as_deref().is_none_or(str::is_empty)
            && app_config.auth.requires_auth(route.auth)
    });
    if any_requires_auth && !app_config.auth.enabled() {
        return Err(RenderError::AuthNotConfigured(
            "有路由要求认证，但实例没有 [auth].public-key。\
             在网关表单的「验签公钥」点『从 adm 拉取』（adm 的 GET /adm/auth/public-key），\
             或手工粘贴 adm 导出的公钥；配了公钥才有验签能力"
                .to_string(),
        ));
    }

    // ---- 四、试装配：网关装得起来 ----
    let report = validate_app_config(&app_config)
        .map_err(|err| RenderError::Validate(err.to_string()))?;
    warnings.extend(report.warnings.iter().cloned());

    // ---- 五、结构比对：这次发布要不要重启 ----
    let structural = match previous {
        None => None,
        Some(previous) => {
            let old: AppConfig = toml::from_str(&previous.content).map_err(|source| {
                RenderError::PreviousContent {
                    release_id: previous.id,
                    source,
                }
            })?;
            structural_change(&old, &app_config)
        }
    };

    Ok(RenderedConfig {
        checksum: checksum(&merged_toml),
        toml: merged_toml,
        app_config,
        report,
        structural_change: structural,
        warnings,
    })
}

/// # 把 `extra_toml` 合并进渲染结果
///
/// ## 参数
/// - `base_toml`：结构化部分序列化出的 TOML
/// - `extra_toml`：实例的高级配置；`None` / 空串 / 全空白都表示没有
/// - `code`：实例标识，仅用于错误信息
/// - `warnings`：被忽略的键追加到这里
///
/// ## 返回值
/// 合并后的 TOML 文本
///
/// ## 错误
/// - [`RenderError::ExtraToml`]：`extra_toml` 不是合法 TOML，或无法重新序列化
fn merge_extra_toml(
    base_toml: &str,
    extra_toml: Option<&str>,
    code: &str,
    warnings: &mut Vec<String>,
) -> Result<String, RenderError> {
    let mut base: toml::Table =
        toml::from_str(base_toml).map_err(|source| RenderError::SelfCheck { source })?;

    // 没有高级配置时也要走一遍 `Table` 再序列化：否则「有没有 extra_toml」
    // 会让同一份配置渲染出两种键序，checksum 随之一变，白白多推一次
    let extra_text = extra_toml.map(str::trim).unwrap_or_default();
    if extra_text.is_empty() {
        return Ok(toml::to_string_pretty(&base)?);
    }

    let extra: toml::Table =
        toml::from_str(extra_text).map_err(|source| RenderError::ExtraToml {
            code: code.to_string(),
            source,
        })?;

    for (key, value) in extra {
        if base.contains_key(&key) {
            warnings.push(format!(
                "高级配置里的 [{key}] 被忽略：该段由结构化数据渲染，请在界面上修改对应记录"
            ));
        } else {
            base.insert(key, value);
        }
    }

    Ok(toml::to_string_pretty(&base)?)
}

/// # 计算文本的 sha256 摘要
///
/// 十六进制小写、64 字符。发布链路里有两处要用同一套算法：
/// 渲染时算「这次渲染的内容摘要」，发布前算「KV 里现在那份内容的摘要」——
/// 两者必须能直接比，所以抽成公开函数而不是各算各的。
///
/// ## 参数
/// - `text`：待摘要的文本（渲染出的 TOML）
///
/// ## 返回值
/// 64 字符的十六进制串
pub fn checksum(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::RenderInput;
    use uiam_api::dic::ListenerKind;
    use uiam_api::vo::{
        UiamGatewayBalancerVo, UiamGatewayListenerVo, UiamGatewayRouteVo, UiamGatewayVo,
    };

    /// 构造一个最小可发布的实例：1 个 HTTP 监听器 + 1 条前缀路由 + 1 个 LB
    fn sample_input() -> RenderInput {
        RenderInput {
            gateway: UiamGatewayVo {
                id: 1u64.into(),
                code: "svr01".to_string(),
                name: "主网关".to_string(),
                consul_key: "gatex/svr01.toml".to_string(),
                extra_toml: None,
                auth_json: Some(r#"{"public-key":"test-public-key"}"#.to_string()),
                open_api_json: None,
                ops_json: None,
                static_json: None,
                upstream_error_json: None,
                remark: None,
                enabled: true,
                creater_id: 1u64.into(),
                create_ms: 0u64.into(),
                updater_id: 1u64.into(),
                update_ms: 0u64.into(),
            },
            listeners: vec![UiamGatewayListenerVo {
                id: 10u64.into(),
                gateway_id: 1u64.into(),
                kind: ListenerKind::Http,
                sort_no: 1,
                addrs_json: r#"[{"addr":"0.0.0.0:8080"}]"#.to_string(),
                remark: None,
                enabled: true,
                creater_id: 1u64.into(),
                create_ms: 0u64.into(),
                updater_id: 1u64.into(),
                update_ms: 0u64.into(),
            }],
            routes: vec![UiamGatewayRouteVo {
                id: 20u64.into(),
                listener_id: 10u64.into(),
                sort_no: 1,
                name: "adm 后台接口".to_string(),
                matcher_json: r#"{"type":"Prefix","urn":["/adm"]}"#.to_string(),
                to_json: r#"{"type":"LoadBalancer","name":"adm-lb"}"#.to_string(),
                log_json: None,
                filters_json: None,
                timeout_json: None,
                limit_json: None,
                api_json: None,
                app_code: None,
                auth: None,
                identity_mode: None,
                enabled: true,
                creater_id: 1u64.into(),
                create_ms: 0u64.into(),
                updater_id: 1u64.into(),
                update_ms: 0u64.into(),
            }],
            api_routes: vec![],
            balancers: vec![UiamGatewayBalancerVo {
                id: 30u64.into(),
                gateway_id: 1u64.into(),
                name: "adm-lb".to_string(),
                config_json: r#"{"type":"Array","backends":["127.0.0.1:9001"]}"#.to_string(),
                remark: None,
                enabled: true,
                creater_id: 1u64.into(),
                create_ms: 0u64.into(),
                updater_id: 1u64.into(),
                update_ms: 0u64.into(),
            }],
            open_api: None,
        }
    }

    #[test]
    fn 最小配置能渲染且能装起来() {
        let rendered = render(&sample_input(), None).expect("应当渲染成功");

        assert!(rendered.toml.contains("[[listeners]]"), "{}", rendered.toml);
        assert!(rendered.toml.contains("/adm"), "{}", rendered.toml);
        assert_eq!(rendered.report.http_listeners, 1);
        assert_eq!(rendered.report.routes, 1);
        assert_eq!(rendered.report.balancers, 1);
        assert_eq!(rendered.checksum.len(), 64);
        assert!(rendered.structural_change.is_none(), "首版不做结构比对");
    }

    #[test]
    fn 应用编码随路由序列化且未绑定时省略() {
        let mut input = sample_input();
        input.routes[0].app_code = Some("consul-ui".to_string());
        let rendered = render(&input, None).expect("绑定应用编码后应当渲染成功");
        assert!(rendered.toml.contains("app-code = \"consul-ui\""), "{}", rendered.toml);
        assert_eq!(rendered.app_config.listeners[0].routes[0].app_code.as_deref(), Some("consul-ui"));

        let unbound = render(&sample_input(), None).expect("未绑定路由应当保持兼容");
        assert!(!unbound.toml.contains("app-code"), "{}", unbound.toml);
        assert_eq!(unbound.app_config.listeners[0].routes[0].app_code, None);
    }

    #[test]
    fn 非法应用编码在发布前指出路由名称() {
        let mut input = sample_input();
        input.routes[0].app_code = Some("Bad_Code".to_string());
        let err = render(&input, None).expect_err("非法编码不能进入发布快照");
        let message = err.to_string();
        assert!(message.contains("adm 后台接口"), "{message}");
        assert!(message.contains("app_code"), "{message}");
    }

    #[test]
    fn 响应过滤器能渲染并自检() {
        let mut input = sample_input();
        input.routes[0].filters_json = Some(
            r#"{"redirect":{"location":"/spa-svr/"}}"#.to_string(),
        );
        let rendered = render(&input, None).expect("过滤器配置必须能被 gatex 自检接受");
        assert!(
            rendered.toml.contains("[listeners.routes.filters]"),
            "{}",
            rendered.toml
        );
        assert!(rendered.toml.contains("redirect"), "{}", rendered.toml);
    }

    #[test]
    fn 默认不写_auth_静态站与接口都是匿名() {
        // 通用网关默认不认证：静态站、接口都不该在配置里冒出 auth 字样。
        // 断言「一个字都不写」，是防止有人改回恒写 auth = false 制造噪音，
        // 也防止默认值被悄悄改成 true。
        let mut input = sample_input();
        input.routes[0].matcher_json = r#"{"type":"Prefix","urn":["/adm-rs-web"]}"#.to_string();
        input.routes[0].to_json = r#"{"type":"Static"}"#.to_string();
        let rendered = render(&input, None).expect("应当渲染成功");
        assert!(
            !rendered.toml.contains("auth = "),
            "默认形态下不该出现 auth 配置：{}",
            rendered.toml
        );
    }

    #[test]
    fn service_通配里已单独配置的服务被剔除并告警() {
        // 生产 svr01 的真实形态：`Prefix /adm-rs-svr`（要认证）与「27 个服务的 Service
        // 通配」（不认证）并存。通配降级后与专属路由等长，靠顺序才有认证——这不能是
        // 发布结果的隐含前提，所以专属路由占住的服务一律从通配里剔除。
        let mut input = sample_input();
        input.balancers[0].config_json =
            r#"{"type":"Consul","base-url":"http://127.0.0.1:8500"}"#.to_string();
        input.routes[0].name = "服务通配".to_string();
        input.routes[0].matcher_json =
            r#"{"type":"Service","svc-name":["adm-rs-svr","syn-svr"]}"#.to_string();

        let dedicated = UiamGatewayRouteVo {
            id: 21u64.into(),
            listener_id: 10u64.into(),
            sort_no: 2,
            name: "adm-rs 后台接口".to_string(),
            matcher_json: r#"{"type":"Prefix","urn":["/adm-rs-svr"]}"#.to_string(),
            to_json: input.routes[0].to_json.clone(),
            ..input.routes[0].clone()
        };
        input.routes.push(dedicated);

        let rendered = render(&input, None).expect("应当渲染成功");
        let emitted = rendered
            .toml
            .lines()
            .find(|line| line.starts_with("svc-name"))
            .unwrap_or_default();
        assert!(emitted.contains("\"syn-svr\""), "{}", rendered.toml);
        assert!(!emitted.contains("\"adm-rs-svr\""), "{}", rendered.toml);
        assert!(
            rendered.warnings.iter().any(|w| w.contains("专属路由")),
            "剔除必须留痕：{:?}",
            rendered.warnings
        );
    }

    #[test]
    fn service_通配被剔除空了直接拒绝渲染() {
        let mut input = sample_input();
        input.balancers[0].config_json =
            r#"{"type":"Consul","base-url":"http://127.0.0.1:8500"}"#.to_string();
        input.routes[0].matcher_json = r#"{"type":"Service","svc-name":["adm"]}"#.to_string();
        let mut duplicate = input.routes[0].clone();
        duplicate.id = 21u64.into();
        duplicate.sort_no = 2;
        duplicate.matcher_json = r#"{"type":"Prefix","urn":["/adm"]}"#.to_string();
        input.routes.push(duplicate);

        let err = render(&input, None).expect_err("通配里一个服务都不剩，发布没有意义");
        assert!(
            matches!(err, RenderError::Validate(ref reason) if reason.contains("已没有任何服务")),
            "错误要指出通配已空：{err}"
        );
    }

    #[test]
    fn 带方法或主机的专属路由不算占用通配前缀() {
        // `POST:/adm` 与 `/adm`（通配降级）在 gatex 里是两条不同的前缀表项，
        // 不构成等长竞争，不能被误剔除。
        let mut input = sample_input();
        input.balancers[0].config_json =
            r#"{"type":"Consul","base-url":"http://127.0.0.1:8500"}"#.to_string();
        input.routes[0].matcher_json = r#"{"type":"Service","svc-name":["adm"]}"#.to_string();
        let mut method_only = input.routes[0].clone();
        method_only.id = 21u64.into();
        method_only.sort_no = 2;
        method_only.matcher_json = r#"{"type":"Prefix","urn":["POST:/adm"]}"#.to_string();
        input.routes.push(method_only);

        let rendered = render(&input, None).expect("应当渲染成功");
        assert!(
            rendered.toml.contains("\"adm\""),
            "限定了方法的专属路由不该让通配丢掉服务：{}",
            rendered.toml
        );
    }

    #[test]
    fn 逐路由超时与限流能渲染并自检() {
        // 这两项是从 KV 里手写配置「转正」的：以前只能直接改 KV，管理面一发布就被抹掉。
        // 现在要求「库里存 JSON → 渲染成 TOML → gatex 自己读得回来」整条链通。
        let mut input = sample_input();
        input.routes[0].timeout_json =
            Some(r#"{"connect":"2s","read":"60s","total-connect":"3s"}"#.to_string());
        input.routes[0].limit_json = Some(r#"{"qps":50,"burst":100,"per-user":true}"#.to_string());
        // per-user 要求路由已认证，否则所有请求共用一个匿名桶
        input.routes[0].auth = Some(true);
        let rendered = render(&input, None).expect("超时与限流必须能被 gatex 自检接受");

        assert!(
            rendered.toml.contains("[listeners.routes.timeout]"),
            "应该渲染出路由级超时段：{}",
            rendered.toml
        );
        // `Duration` 的序列化会把 60s 归一成 `1m`，所以只断言「写进去了」，
        // 数值正确性看下面读回来的 `AppConfig`。
        assert!(rendered.toml.contains("read = "), "{}", rendered.toml);
        assert!(
            rendered.toml.contains("[listeners.routes.limit]"),
            "应该渲染出路由级限流段：{}",
            rendered.toml
        );
        assert!(
            rendered.toml.contains("per-user = true"),
            "{}",
            rendered.toml
        );

        // 反向断言：读回来的 `AppConfig` 里这两项确实有值，不是渲染完就丢
        let route = &rendered.app_config.listeners[0].routes[0];
        assert_eq!(
            route.timeout.as_ref().and_then(|timeout| timeout.read),
            Some(std::time::Duration::from_secs(60))
        );
        assert_eq!(route.limit.as_ref().map(|limit| limit.qps), Some(50));
    }

    #[test]
    fn 没配超时与限流时一个字都不写() {
        // 写死默认值等于把 gatex 的默认值冻结在管理面里，上游改了这边不会跟。
        // 断言只针对**路由段**：负载均衡器的健康检查本来就有自己的 `timeout`。
        let input = sample_input();
        let rendered = render(&input, None).expect("应当渲染成功");
        assert!(
            !rendered.toml.contains("[listeners.routes.timeout]"),
            "没配超时不该渲染出路由级超时段：{}",
            rendered.toml
        );
        assert!(
            !rendered.toml.contains("[listeners.routes.limit]"),
            "没配限流不该渲染出路由级限流段：{}",
            rendered.toml
        );
    }

    #[test]
    fn 限流配成_0_在发布前就被拒() {
        // qps = 0 在网关侧是装配期错误（不是「静默关闭限流」）。管理面必须
        // 在发布前就拦住，否则用户点了发布只看到网关起不来。
        let mut input = sample_input();
        input.routes[0].limit_json = Some(r#"{"qps":0}"#.to_string());
        let error = render(&input, None).expect_err("qps = 0 不能发布");
        assert!(error.to_string().contains("qps"), "错误要指到 qps：{error}");
    }

    #[test]
    fn 要求认证却没公钥时发布被拒() {
        let mut input = sample_input();
        input.gateway.auth_json = Some(r#"{"public-key":""}"#.to_string());
        input.routes[0].auth = Some(true);
        let error = render(&input, None).expect_err("没公钥不能发布");
        assert!(
            error.to_string().contains("public-key"),
            "错误要指到具体配置：{error}"
        );
    }

    /// 渲染结果里有没有**路由级**的 `access-policy`
    ///
    /// 不能用 `toml.contains("access-policy")`：实例级 `[auth]` 里还有
    /// `default-access-policy`，会被一起命中，断言就变成永远为真。
    fn route_policy_lines(toml: &str) -> Vec<&str> {
        toml.lines()
            .filter(|line| line.trim_start().starts_with("access-policy"))
            .collect()
    }

    #[test]
    fn 显式不认证的路由写出_access_policy_public() {
        // 三态里的 false 不能省：实例默认要求认证时，这条就是那个「开口子」，
        // 省略掉它会被实例默认吃掉，静态站/登录页立刻 401。
        let mut input = sample_input();
        input.routes[0].auth = Some(false);
        let rendered = render(&input, None).expect("应当渲染成功");
        assert_eq!(
            route_policy_lines(&rendered.toml),
            vec![r#"access-policy = "public""#],
            "显式不认证必须写进配置：{}",
            rendered.toml
        );
    }

    #[test]
    fn 要求认证的路由渲染出_access_policy_authz() {
        let mut input = sample_input();
        input.routes[0].auth = Some(true);
        let rendered = render(&input, None).expect("应当渲染成功");
        // `authz` 而不是 `authn`：管理面的布尔口径对齐网关旧 `auth = true` 的语义
        // （验签 + 按 `authz-mode` 判权）。映射成 `authn` 会在 authz 切成 enforce
        // 的那天把这些路由悄悄降级成「只要求登录」。
        assert_eq!(
            route_policy_lines(&rendered.toml),
            vec![r#"access-policy = "authz""#],
            "要求认证必须真的写进配置，否则该保护的路由在裸奔：{}",
            rendered.toml
        );
        // 已废弃的 `auth` 不许再写：两个键表达同一件事，迟早有人只改一个
        assert!(
            !rendered.toml.contains("auth = true"),
            "不应再渲染已废弃的 auth 字段：{}",
            rendered.toml
        );
    }

    #[test]
    fn 不写三态时不渲染访问策略() {
        // None = 随实例 `[auth] default-access-policy`。写死 `public` 等于把
        // 实例默认值冻结在渲染结果里，实例上改默认值就再也不起作用。
        let mut input = sample_input();
        input.routes[0].auth = None;
        let rendered = render(&input, None).expect("应当渲染成功");
        assert!(
            route_policy_lines(&rendered.toml).is_empty(),
            "没配就不该写：{}",
            rendered.toml
        );
    }

    #[test]
    fn 同一份数据渲染两次字节流一致() {
        let first = render(&sample_input(), None).expect("第一次");
        let second = render(&sample_input(), None).expect("第二次");

        assert_eq!(first.toml, second.toml, "顺序必须确定，否则 checksum 不稳定");
        assert_eq!(first.checksum, second.checksum);
    }

    #[test]
    fn 有没有_extra_toml_不影响键序() {
        // 早期实现在「没有 extra_toml」时直接返回结构化序列化的原文，
        // 导致同一份配置因为多了一段高级配置就整体换了键序、checksum 随之变化。
        // 这里锁住：两种情况下结构化段的相对顺序必须一致。
        let plain = render(&sample_input(), None).expect("无高级配置");
        let mut with_extra = sample_input();
        with_extra.gateway.extra_toml = Some("[pingora-conf]\nthreads = 2\n".to_string());
        let extra = render(&with_extra, None).expect("有高级配置");

        let keys = |text: &str| -> Vec<String> {
            text.lines()
                .filter(|line| line.starts_with('['))
                .map(|line| line.to_string())
                .collect()
        };
        let plain_keys = keys(&plain.toml);
        let extra_keys = keys(&extra.toml);
        assert_eq!(
            plain_keys,
            extra_keys[..plain_keys.len()].to_vec(),
            "结构化段的键序必须与有没有 extra_toml 无关"
        );
    }

    #[test]
    fn extra_toml_能补_pingora_conf() {
        let mut input = sample_input();
        input.gateway.extra_toml = Some("[pingora-conf]\nthreads = 8\n".to_string());

        let rendered = render(&input, None).expect("应当渲染成功");
        assert!(rendered.toml.contains("threads = 8"), "{}", rendered.toml);
        assert_eq!(rendered.app_config.pingora_conf.0.threads, 8);
    }

    #[test]
    fn extra_toml_不能覆盖结构化段() {
        let mut input = sample_input();
        input.gateway.extra_toml = Some("listeners = []\n".to_string());

        let rendered = render(&input, None).expect("应当渲染成功");
        assert_eq!(
            rendered.app_config.listeners.len(),
            1,
            "结构化段必须来自数据库"
        );
        assert!(
            rendered.warnings.iter().any(|w| w.contains("listeners")),
            "被忽略的键要提示: {:?}",
            rendered.warnings
        );
    }

    #[test]
    fn extra_toml_语法错误被拒绝() {
        let mut input = sample_input();
        input.gateway.extra_toml = Some("[pingora-conf\nthreads = 8".to_string());

        let err = render(&input, None).expect_err("语法错误必须拒绝");
        assert!(
            matches!(err, RenderError::ExtraToml { .. }),
            "应归到 extra_toml 错误: {err:?}"
        );
    }

    #[test]
    fn 引用不存在的负载均衡器被拒绝() {
        let mut input = sample_input();
        input.routes[0].to_json = r#"{"type":"LoadBalancer","name":"not-exist"}"#.to_string();

        let err = render(&input, None).expect_err("必须拒绝");
        assert!(
            matches!(err, RenderError::Validate(ref reason) if reason.contains("not-exist")),
            "错误要指出是哪个 LB: {err:?}"
        );
    }

    #[test]
    fn 停用的路由不参与渲染且给出提示() {
        let mut input = sample_input();
        input.routes[0].enabled = false;

        let rendered = render(&input, None).expect("应当渲染成功");
        assert_eq!(rendered.app_config.listeners[0].routes.len(), 0);
        assert!(
            rendered.warnings.iter().any(|w| w.contains("已停用")),
            "要提示有记录被跳过: {:?}",
            rendered.warnings
        );
    }

    #[test]
    fn 改监听地址被判为结构性变更() {
        let previous = render(&sample_input(), None).expect("首版");

        let mut next = sample_input();
        next.listeners[0].addrs_json = r#"[{"addr":"0.0.0.0:9090"}]"#.to_string();
        let rendered = render(
            &next,
            Some(&PreviousRelease {
                id: 1u64.into(),
                content: previous.toml.clone(),
            }),
        )
        .expect("第二版");

        let reason = rendered
            .structural_change
            .expect("改监听地址必须要求重启");
        assert!(reason.contains("addrs"), "原因要点明字段: {reason}");
    }

    #[test]
    fn 只改路由不算结构性变更() {
        let previous = render(&sample_input(), None).expect("首版");

        let mut next = sample_input();
        next.routes[0].matcher_json = r#"{"type":"Prefix","urn":["/api"]}"#.to_string();
        let rendered = render(
            &next,
            Some(&PreviousRelease {
                id: 1u64.into(),
                content: previous.toml.clone(),
            }),
        )
        .expect("第二版");

        assert!(rendered.structural_change.is_none(), "改路由应当可热更新");
    }

    #[test]
    fn tcp_路由上的_http_匹配器会告警而不是静默降级() {
        // 前端复用同一套路由表单，用户在 TCP 路由上填 Regex 是常见误操作。
        // 早期实现直接取 Default，界面上看着配了、实际没生效。
        let mut input = sample_input();
        input.listeners[0].kind = ListenerKind::Tcp;
        input.routes[0].matcher_json = r#"{"type":"Regex","regex":"([a-z"}"#.to_string();
        input.routes[0].to_json = r#"{"type":"Host","addr":"10.0.0.5:6379"}"#.to_string();
        input.balancers.clear();

        let rendered = render(&input, None).expect("降级后仍应可渲染");
        assert!(
            rendered
                .warnings
                .iter()
                .any(|w| w.contains("在 TCP 监听器上无效")),
            "必须提示匹配器被忽略: {:?}",
            rendered.warnings
        );
    }

    #[test]
    fn tcp_监听器下多条_default_路由会告警() {
        let mut input = sample_input();
        input.listeners[0].kind = ListenerKind::Tcp;
        input.routes[0].matcher_json = r#"{"type":"Default"}"#.to_string();
        input.routes[0].to_json = r#"{"type":"Host","addr":"10.0.0.5:6379"}"#.to_string();
        let mut second = input.routes[0].clone();
        second.id = 21u64.into();
        second.name = "第二条".to_string();
        input.routes.push(second);
        input.balancers.clear();

        let rendered = render(&input, None).expect("应当渲染成功");
        assert!(
            rendered
                .warnings
                .iter()
                .any(|w| w.contains("只有第一条会生效")),
            "要提示后者不生效: {:?}",
            rendered.warnings
        );
    }

    #[test]
    fn tcp_监听器渲染到_tcp_listeners() {
        let mut input = sample_input();
        input.listeners[0].kind = ListenerKind::Tcp;
        input.routes[0].matcher_json = r#"{"type":"Default"}"#.to_string();
        input.routes[0].to_json = r#"{"type":"Host","addr":"10.0.0.5:6379"}"#.to_string();
        input.balancers.clear();

        let rendered = render(&input, None).expect("应当渲染成功");
        assert_eq!(rendered.app_config.listeners.len(), 0);
        assert_eq!(rendered.app_config.tcp_listeners.len(), 1);
        assert_eq!(rendered.app_config.tcp_listeners[0].routes.len(), 1);
    }

    /// 造一份只带一条开放 API 授权的输入；密钥用导入测试里那对可解析的样本
    fn input_with_credential(replay_protect: bool, replay_window_ms: i64) -> RenderInput {
        use gatex_svr::config::{OpenApiConfig, OpenApiCredentialConfig};

        let mut input = sample_input();
        input.open_api = Some(OpenApiConfig {
            credentials: vec![OpenApiCredentialConfig {
                code: "ORG_A".to_string(),
                user_id: "LlHhLlJiTtYiSsFfRrZzPpTt20231226".to_string(),
                public_key: "MDNiNzU5YTYwYjJjYzAzNmM3ZWM2Y2Q2M2JjMWVjZjZmODExMGEwYTFjMWM1MDUwZDAyOGUzOTQ1ODZlNDQ4NjU2"
                    .to_string(),
                private_key: None,
                sort_order: 1,
                enabled: true,
                replay_protect,
                replay_window_ms,
            }],
            ..Default::default()
        });
        input
    }

    #[test]
    fn 重放防护默认不开启() {
        // 老数据（false / 0）必须渲染成「不校验」，与改动前完全一致
        let rendered = render(&input_with_credential(false, 0), None).expect("应当渲染成功");
        assert!(
            rendered.toml.contains("replay-protect = false"),
            "{}",
            rendered.toml
        );
        assert!(
            rendered.toml.contains("replay-window-ms = 0"),
            "{}",
            rendered.toml
        );
        let credential = &rendered.app_config.open_api.credentials[0];
        assert!(!credential.replay_protect);
        assert_eq!(credential.replay_window_ms, 0);
    }

    #[test]
    fn 重放防护随字段渲染() {
        // 库里打开开关并给出窗口后，渲染结果必须原样下发，而不是还写死 false / 0
        let rendered = render(&input_with_credential(true, 300_000), None).expect("应当渲染成功");
        assert!(
            rendered.toml.contains("replay-protect = true"),
            "{}",
            rendered.toml
        );
        assert!(
            rendered.toml.contains("replay-window-ms = 300000"),
            "{}",
            rendered.toml
        );
        let credential = &rendered.app_config.open_api.credentials[0];
        assert!(credential.replay_protect);
        assert_eq!(credential.replay_window_ms, 300_000);
    }
}

