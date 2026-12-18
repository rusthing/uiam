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
//! 数据目录改了之后先跑这个测试，再用 perm-sync 校验/落库。
//!
//! 打印当前代码路由（生成数据时用）：
//! `cargo test -p uiam-svr --test perm_coverage -- --nocapture`

// 必须显式引用本 crate：否则测试二进制不链接它，`ROUTE_SPEC_SLICE` 为空。
use uiam_svr as _;

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

/// 一条接口：`(HTTP 方法, 路径形状)`
type Route = (String, String);

/// 与 perm-sync 完全同一口径：参数段归一成 `{}`，`{*rest}` 归一成 `*`。
fn shape(template: &str) -> String {
    template
        .split('/')
        .map(|segment| {
            if segment.starts_with('{') && segment.ends_with('}') {
                if segment.starts_with("{*") { "*" } else { "{}" }
            } else if segment == "*" {
                "*"
            } else {
                segment
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn data_file() -> PathBuf {
    // CARGO_MANIFEST_DIR = <repo>/uiam-svr
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("uiam-svr 的上级目录")
        .join("data/route.jsonl")
}

/// 从 `data/route.jsonl` 里读 `(方法, 路径)`；只取 `m` / `p` 两个字段。
fn declared_routes() -> BTreeSet<Route> {
    let path = data_file();
    let text = fs::read_to_string(&path).unwrap_or_else(|error| panic!("读取 {}: {error}", path.display()));
    let mut out = BTreeSet::new();
    for (index, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let value: serde_json::Value = serde_json::from_str(line).unwrap_or_else(|error| {
            panic!("{}:{} 不是合法 JSON：{error}", path.display(), index + 1)
        });
        let method = value
            .get("m")
            .and_then(|item| item.as_str())
            .unwrap_or_else(|| panic!("{}:{} 缺少 m", path.display(), index + 1));
        let template = value
            .get("p")
            .and_then(|item| item.as_str())
            .unwrap_or_else(|| panic!("{}:{} 缺少 p", path.display(), index + 1));
        out.insert((method.to_ascii_uppercase(), shape(template)));
    }
    out
}

fn code_routes() -> BTreeSet<Route> {
    robotech::web::collect_route_specs()
        .into_iter()
        .map(|spec| (spec.method.to_ascii_uppercase(), shape(spec.template)))
        .collect()
}

#[test]
fn 路由声明与代码注册双向相等() {
    let code = code_routes();
    let declared = declared_routes();

    let missing: Vec<_> = code.difference(&declared).collect();
    let extra: Vec<_> = declared.difference(&code).collect();

    assert!(
        code.len() > 100,
        "采集到的代码路由只有 {} 条，疑似测试二进制没有链接 uiam_svr",
        code.len()
    );
    assert!(
        missing.is_empty(),
        "代码里有、data/route.jsonl 未声明（{} 条）：{:?}",
        missing.len(),
        missing
    );
    assert!(
        extra.is_empty(),
        "data/route.jsonl 声明了、代码里没有（{} 条）：{:?}",
        extra.len(),
        extra
    );
}

#[test]
fn 路由清单可打印() {
    // 给 `--nocapture` 用：生成/核对 data/route.jsonl 时的现场依据。
    let code = code_routes();
    println!("ROUTE_COUNT={}", code.len());
    for (method, shape) in &code {
        println!("{method} {shape}");
    }
}
