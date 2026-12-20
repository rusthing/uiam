//! # 契约门禁：代码注册的路由 vs `data/route.jsonl` 声明
//!
//! 声明文件是网关鉴权与权限点的唯一事实来源，必须与 `#[router]` 实际注册的路由
//! **双向相等**：
//!
//! - 代码有、数据没有 → 上线后网关判「路径未登记」，enforce 模式下直接 401
//! - 数据有、代码没有 → 权限树里挂着永远打不到的接口
//!
//! 比对逻辑在框架里（`robotech::web::assert_route_declarations`），13 个服务共用
//! 一份实现，这里只给本仓的常量与入口。判定口径是**路径形状**
//! （`/uiam/gateway/{id}` → `/uiam/gateway/{}`），与网关 URN、
//! `adm_route_registry.route_shape` 同一个字符串；参数名不同不算不一致。
//!
//! ## 为什么放在 `src/` 而不是 `tests/`
//!
//! `ROUTE_SPEC_SLICE` 是 `distributed_slice` 静态，**不随 rlib 链接进集成测试
//! 二进制**。放到 `tests/` 里 `collect_route_specs()` 会返回空集，门禁变成永远通过
//! 的空转。放在 `src/` 下的 `#[cfg(test)] mod`，随 lib 单元测试一起编译，切片完整。
//!
//! 本仓先前只有 `tests/perm_coverage.rs`（权限点覆盖率，读 SQL 与源码文本），
//! 没有一份校验「路由声明 vs 路由注册」的门禁，217 条路由长期无人守；本模块补上。

use robotech::web::OpenApiUiMode;

/// 服务键：`data/route.jsonl` 里的路径第一段与网关 URN 都用它
const SERVICE: &str = "uiam";

/// 声明文件：`<repo>/data/route.jsonl`
fn declared() -> String {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../data/route.jsonl");
    std::fs::read_to_string(path).unwrap_or_else(|error| panic!("读取 {path}：{error}"))
}

/// 本仓配置里声明的文档视图模式：`web.openapi-ui`
///
/// 不硬编码成 `Authn`：模式一变，声明文件就该跟着变，漏改要在这里失败而不是上线 401。
/// 只认 toml 原文，不加载完整配置——配置会被环境变量与 Consul KV 覆盖，那是运行期
/// 的事，门禁要守的是「仓里的配置与仓里的声明一致」。
fn openapi_ui_mode() -> OpenApiUiMode {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/uiam-svr.toml");
    let text = std::fs::read_to_string(path).unwrap_or_else(|error| panic!("读取 {path}：{error}"));
    let value = text
        .lines()
        .map(str::trim)
        .find_map(|line| line.strip_prefix("openapi-ui"))
        .and_then(|rest| rest.split_once('='))
        .map(|(_, value)| value.trim().trim_matches('"').to_string())
        .unwrap_or_else(|| "local".to_string());
    match value.as_str() {
        "off" => OpenApiUiMode::Off,
        "authn" => OpenApiUiMode::Authn,
        "local" => OpenApiUiMode::Local,
        other => panic!("uiam-svr.toml 的 openapi-ui 取值不认识：{other}"),
    }
}

#[test]
fn 路由声明与代码注册双向相等() {
    // 框架在启动时按同一份配置声明 Swagger UI 的路由事实，门禁这里补一次，保证
    // 「测试看到的路由表 = 启动后的路由表」。
    robotech::web::declare_swagger_routes(SERVICE, openapi_ui_mode());
    robotech::web::assert_route_declarations(SERVICE, &declared());
}

/// 文档视图模式必须与声明文件自洽：`authn` 就要两条，其余模式一条都不能有。
#[test]
fn 文档视图模式与声明文件一致() {
    let mode = openapi_ui_mode();
    let count = declared()
        .lines()
        .filter(|line| line.contains("/swagger-ui"))
        .count();
    let expected = if mode == OpenApiUiMode::Authn { 2 } else { 0 };
    assert_eq!(
        count, expected,
        "openapi-ui={mode:?}，data/route.jsonl 里 swagger-ui 声明应有 {expected} 条，实际 {count} 条"
    );
}

/// 覆盖率的现场依据（`--nocapture` 时可见）：契约文档能出多少强类型操作。
#[test]
fn 契约覆盖率可打印() {
    let health = robotech::web::contract_doc().health();
    println!(
        "契约覆盖：total={} typed={} placeholder={} coverage={:.2}% modules={}",
        health.routes_total,
        health.routes_typed,
        health.routes_placeholder,
        health.coverage * 100.0,
        health.modules
    );
    assert!(
        health.routes_total > 100,
        "采集到的路由只有 {} 条，疑似切片没链接",
        health.routes_total
    );
}
