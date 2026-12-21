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

/// 服务键：`data/route.jsonl` 里的路径第一段与网关 URN 都用它
const SERVICE: &str = "uiam";

/// 声明文件：`<repo>/data/route.jsonl`
fn declared() -> String {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../data/route.jsonl");
    std::fs::read_to_string(path).unwrap_or_else(|error| panic!("读取 {path}：{error}"))
}

#[test]
fn 路由声明与代码注册双向相等() {
    // 契约面两条（`openapi.json`、`swagger-ui`）由框架按服务键计入期望，与部署上的
    // `openapi-ui` 模式无关：声明是平台口径，挂不挂是部署选择。门禁因此不读配置
    // ——配置已在 Consul KV，测试读不到。
    robotech::web::assert_route_declarations(SERVICE, &declared());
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
