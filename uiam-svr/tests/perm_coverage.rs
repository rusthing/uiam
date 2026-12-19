//! # uiam 路由声明覆盖率硬门禁
//!
//! `data/route.jsonl` 是网关鉴权与权限点的唯一事实来源；它必须与 `#[router]` 宏
//! 实际注册的路由**双向相等**：
//!
//! - 代码有、数据没有 → 上线后网关判「路径未登记」，enforce 模式下直接 401
//! - 数据有、代码没有 → 权限树里挂着永远打不到的接口
//!
//! 路由清单取自 `robotech::web::collect_route_specs()`（宏与 `.route(...)` 同源
//! 生成），不靠正则扫源码，避免宏展开与手写路由被漏掉。
//!
//! 比对逻辑在框架里（`robotech::web::assert_route_declarations`），13 个服务共用
//! 一份实现。框架自带的 `/{服务}/openapi.json` 由框架侧并进「代码」；`/_meta/*`
//! 是进程内端点，不声明也不比对。
//!
//! 数据目录改了之后先跑这个测试，再用 perm-sync 校验/落库。
//!
//! 打印当前代码路由（生成数据时用）：
//! `cargo test -p uiam-svr --test perm_coverage -- --nocapture`

// 必须显式引用本 crate：否则测试二进制不链接它，`ROUTE_SPEC_SLICE` 为空。
use uiam_svr as _;

use std::path::{Path, PathBuf};

fn data_file() -> PathBuf {
    // CARGO_MANIFEST_DIR = <repo>/uiam-svr
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("uiam-svr 的上级目录")
        .join("data/route.jsonl")
}

/// 本仓配置里的文档视图模式（`web.openapi-ui`，缺省 `local`）
///
/// 只认 toml 原文：运行期可能被环境变量或 Consul 覆盖，那是部署的事；门禁守的是
/// 「仓里的配置与仓里的声明一致」，漏改要在这里失败，而不是上线 401。
fn openapi_ui_mode() -> robotech::web::OpenApiUiMode {
    use robotech::web::OpenApiUiMode;
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("uiam-svr.toml");
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("读取 {}: {error}", path.display()));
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
        other => panic!("uiam-svr.toml 的 openapi-ui 取值不认识: {other}"),
    }
}

#[test]
fn 路由声明与代码注册双向相等() {
    let path = data_file();
    let declared = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("读取 {}: {error}", path.display()));
    // 文档视图路由由框架按 `web.openapi-ui` 在启动时声明；门禁按仓里的 toml 补同样的
    // 声明，保证「测试看到的路由表 = 启动后的路由表」，而不是硬编码某个模式。
    robotech::web::declare_swagger_routes("uiam", openapi_ui_mode());
    robotech::web::assert_route_declarations("uiam", &declared);
}

#[test]
fn 路由清单可打印() {
    // 给 `--nocapture` 用：生成/核对 data/route.jsonl 时的现场依据。
    let code = robotech::web::collect_route_specs();
    println!("ROUTE_COUNT={}", code.len());
    for spec in &code {
        println!(
            "{} {}",
            spec.method.to_ascii_uppercase(),
            robotech::web::route_shape(spec.template)
        );
    }
}
