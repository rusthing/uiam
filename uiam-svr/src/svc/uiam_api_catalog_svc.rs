//! # 接口目录（契约聚合读模型）
//!
//! 把「全后端有哪些接口」收成一份可查询的快照，取代散落的 Swagger 页面。
//!
//! ## 事实来源只有两个
//!
//! 1. **各服务自己的机器契约** `GET /_meta/contract`——由 robotech 框架在
//!    启动时把 `#[router]` 的路由表与 `#[utoipa::path]` 的类型推导合并而成，
//!    所以它天生与代码同源，不存在"文档写一套、代码跑一套"。
//!
//!    这里读 `/_meta/contract` 而不是 `/{svc}/openapi.json`：两者是**同一份文档的
//!    同一个 handler**（都走 `contract_handler`），但定位不同——`/_meta/*` 只活在
//!    overlay 内网里、不出网关，属于服务间的机器读取；`/{svc}/openapi.json` 是
//!    给外部工具的标准出口，落在 `authn` 策略下。若聚合走后者，目录能不能出数据
//!    就取决于"这次请求有没有身份头"，等于把一个盘点动作绑到人身上——不可接受。
//! 2. **权限登记表** `GET /adm/route-registry/rows`——`perm-sync` 从各仓
//!    `data/route.jsonl` 写入的投影，是网关判权的依据。
//!
//! 两者的连接键是 URN：契约侧 `operationId = "{方法}:{形状}"`，登记侧
//! `"{方法}:{route_shape}"`，同一个族，直接 join。
//!
//! **不要用 `svc_code` 做连接键**。两侧的"服务名"是两套命名空间：
//! 路径前缀 `adm`（由代码里的路由派生，也是网关的路由维度）与登记归属
//! `adm-svr`（`data/meta.jsonl`，权限体系沿用的旧名，部署改名也不必动它）。
//! 形状本身带服务前缀（`/adm/user/{}`），所以 `(方法, 形状)` 已经全局唯一；
//! `svc_code` 只作为该服务的**登记归属**展示（`registrySvc`）。
//!
//! ## 为什么要运行期拉、不生成静态清单
//!
//! 排障时用户问的是"**现在这版**有没有这个接口"。静态清单在 CI 里生成，
//! 一旦有人跳过流水线直接部署，清单立刻开始说谎，而且没有任何信号提示它旧了。
//! 运行期拉取把"快照年龄"暴露给前端（`ageMs`），旧了看得见。
//!
//! ## 服务清单来自 `[api.*]` 配置
//!
//! 不多造一套配置：`[api.adm]`、`[api.oss]` 这些条目本来就在，`key` 是**服务键**
//! （= 路由里的路径前缀）。要纳管一个新服务，加一段配置即可，不动代码。uiam
//! 自己永远在清单里，用进程内的 `contract_doc()`，不发 HTTP。

use std::cmp::Ordering as CmpOrdering;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use arc_swap::{ArcSwap, ArcSwapOption};
use robotech::api_client::ApiClientConfig;
use robotech::dao::{FieldCond, FieldOp, SearchParams};
use robotech::micro_svc::FeignApiClient;
use robotech::svc::SvcError;
use robotech::web::{contract_doc, route_shape};
use serde::Deserialize;
use tracing::{info, warn};
use uiam_api::dto::{UiamApiCatalogQuery, UiamApiDetailQuery};
use uiam_api::vo::{
    UiamApiCatalogOverviewVo, UiamApiCatalogPageVo, UiamApiCatalogStatsVo, UiamApiDetailVo,
    UiamApiRouteVo, UiamApiServiceVo,
};

/// 快照有效期（毫秒）
///
/// 60 秒是"够新"与"别把 14 个服务当健康检查打"的折中：契约只在发版时变，
/// 用户点刷新（`POST /refresh`）随时可以强制重建。
const SNAPSHOT_TTL_MS: u64 = 60_000;

/// 每页默认条数
const DEFAULT_PAGE_SIZE: u32 = 50;
/// 单个操作最多收多少个字段名
///
/// 一个 `PageRx<T>` 的闭包能到几百个名字；再往上对"搜字段"没有增量价值，
/// 只会让快照变大、命中变糊。
const MAX_OPERATION_FIELDS: usize = 400;
/// 每页最大条数
const MAX_PAGE_SIZE: u32 = 200;

/// 当前快照
static SNAPSHOT: LazyLock<ArcSwapOption<CatalogSnapshot>> =
    LazyLock::new(|| ArcSwapOption::const_empty());

/// 各服务的 HTTP 客户端，`setup` 时建一次、配置热更新重建
static CLIENTS: LazyLock<ArcSwap<Vec<(String, Arc<FeignApiClient>)>>> =
    LazyLock::new(|| ArcSwap::from_pointee(Vec::new()));

/// 拉登记表用的 adm 客户端
static ADM_CLIENT: LazyLock<ArcSwapOption<FeignApiClient>> =
    LazyLock::new(|| ArcSwapOption::const_empty());

/// 重建中标记：拉取要跨多个服务、总耗时可达数秒，并发请求不该各自再拉一遍。
/// 用无锁标记而不是 `tokio::sync::Mutex`——拿不到标记的直接读旧快照，不排队。
static REBUILDING: AtomicBool = AtomicBool::new(false);

/// 一个服务拉回来的文档
#[derive(Debug, Clone)]
struct ServiceDoc {
    key: String,
    title: String,
    version: String,
    error: Option<String>,
    /// 完整文档，详情接口从这里取原文
    doc: Option<serde_json::Value>,
    rows: Vec<RouteRow>,
    /// 框架自述的端点（`x-robotech.frameworkRoutes`）：`/_meta/*` 与
    /// `/{svc}/openapi.json`。它们不在 `paths` 里，但确实可访问且有登记行，
    /// 对账时要算「已声明」，否则会误报 stale。
    framework_ids: BTreeSet<String>,
    /// 框架报出的「文档有、路由表无」（`x-robotech.unregistered`）：`#[utoipa::path]`
    /// 存在而 `#[router]` 没注册这个 (方法, 路径)，运行期一定打不到。
    /// 这条事实只有服务自己知道（要拿 `ROUTE_SPEC_SLICE` 比），所以由契约文档带出来。
    drift_rows: Vec<RouteRow>,
}

/// 目录行的内部形态（对外的 `state`/`access_policy` 在对账阶段填）
#[derive(Debug, Clone)]
struct RouteRow {
    svc: String,
    module: String,
    method: String,
    shape: String,
    template: String,
    operation_id: String,
    summary: Option<String>,
    tags: Vec<String>,
    source: String,
    state: String,
    access_policy: Option<String>,
    /// 登记表里的归属服务名（`svc_code`），与路径前缀不同名，如 `adm-svr`
    registry_svc: Option<String>,
    /// 这个操作可达的字段名（小写、去重）
    ///
    /// 速查最常问的不是"哪个接口叫 user"，而是"哪个接口带 `alertLevel`"。
    /// 只按路径/摘要搜，这类问题只能靠人去翻详情；把字段名收进快照是为了让
    /// 关键字直接命中它。字段来自请求体、参数与响应三处的 schema 引用闭包，
    /// 不是整份文档的字段表——整份会让任何接口都命中任何字段。
    fields: Vec<String>,
}

/// 一次聚合的结果
#[derive(Debug)]
struct CatalogSnapshot {
    generated_at: u64,
    registry_error: Option<String>,
    services: Vec<ServiceDoc>,
    /// 对账后按 `(服务, 形状, 方法)` 排序的全量行，分页只在这个 Vec 上过滤
    rows: Vec<RouteRow>,
}

/// 登记表行（只取对账需要的字段）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryRow {
    svc_code: String,
    method: String,
    route_shape: String,
    path_template: String,
    access_policy: String,
    /// `ok` 或 `stale`；`stale` 是 perm-sync 停用后留下的墓碑
    state: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0)
}

fn runtime_error(message: impl Into<String>) -> SvcError {
    SvcError::Runtime(anyhow::anyhow!(message.into()))
}

/// # 取快照（必要时重建）
///
/// ## 返回值
/// 当前快照；重建失败时仍是上一次成功的快照
async fn snapshot() -> Arc<CatalogSnapshot> {
    let current = SNAPSHOT.load_full();
    if let Some(snapshot) = &current
        && now_ms().saturating_sub(snapshot.generated_at) < SNAPSHOT_TTL_MS
    {
        return snapshot.clone();
    }
    if REBUILDING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        // 别人正在建：宁可给稍旧的快照，也不让请求排队
        if let Some(snapshot) = current {
            return snapshot;
        }
        return Arc::new(build().await);
    }
    let built = Arc::new(build().await);
    SNAPSHOT.store(Some(built.clone()));
    REBUILDING.store(false, Ordering::Release);
    built
}

/// # 强制重建
///
/// 忽略 TTL，用于"我刚发完版，立刻要看到新契约"。已有构建在跑时等它结束、
/// 再读一次，而不是并发再建一份。
pub async fn refresh() -> Result<UiamApiCatalogOverviewVo, SvcError> {
    SNAPSHOT.store(None);
    let snapshot = snapshot().await;
    Ok(overview_of(&snapshot))
}

/// # 目录概况
pub async fn overview() -> Result<UiamApiCatalogOverviewVo, SvcError> {
    let snapshot = snapshot().await;
    Ok(overview_of(&snapshot))
}

/// # 分页查询接口（原始查询串）
///
/// 列筛选与多字段排序沿用框架的 `字段-op` / `字段-0` 与 `_orderBy` 口径：
/// `Query<Dto>` 只能有一个提取器，业务字段用 [`dto_from_raw`] 还原，未知字段
/// （列运算符、无关键）在内存过滤里静默忽略，与 Bean Searcher 行为一致。
pub async fn page_raw(raw: &HashMap<String, String>) -> Result<UiamApiCatalogPageVo, SvcError> {
    let query = dto_from_raw(raw);
    let params = SearchParams::from_query(&column_filter_params(raw));
    let order_by = normalize(&query.order_by);
    let snapshot = snapshot().await;
    page_of(&snapshot, &query, params.conds(), order_by.as_deref())
}

/// # 分页查询接口（DTO 入口，供既有调用方与测试使用）
pub async fn page(query: UiamApiCatalogQuery) -> Result<UiamApiCatalogPageVo, SvcError> {
    let order_by = normalize(&query.order_by);
    let snapshot = snapshot().await;
    page_of(&snapshot, &query, &[], order_by.as_deref())
}

fn page_of(
    snapshot: &CatalogSnapshot,
    query: &UiamApiCatalogQuery,
    conds: &[FieldCond],
    order_by: Option<&str>,
) -> Result<UiamApiCatalogPageVo, SvcError> {
    let svc = normalize(&query.svc);
    let module = normalize(&query.module);
    let method = normalize(&query.method).map(|value| value.to_ascii_uppercase());
    // 多关键字口径统一走 robotech::keyword（空白分隔、引号短语、全部命中）
    let keywords = normalize(&query.keyword)
        .map(|value| robotech::keyword::parse_keywords(&value))
        .unwrap_or_default();
    let state = normalize(&query.state);
    let source = normalize(&query.source);

    // `retired` 是已停用的墓碑：默认列表不展示，要审计就显式给 state 条件
    // （DTO 的 state 或表头列筛选的 state=... / state-op=... 任意一种）。
    let has_state_filter =
        state.is_some() || conds.iter().any(|cond| canonical_field(&cond.field) == "state");
    let filter = RowFilter {
        svc: svc.as_deref(),
        module: module.as_deref(),
        method: method.as_deref(),
        state: state.as_deref(),
        source: source.as_deref(),
        keywords: &keywords,
        conds,
        apply_state: true,
    };

    let mut matched: Vec<&RouteRow> = snapshot
        .rows
        .iter()
        .filter(|row| filter.matches(row))
        .filter(|row| has_state_filter || row.state != "retired")
        .collect();
    sort_rows(&mut matched, order_by);

    let page = query.page.unwrap_or(1).max(1);
    let page_size = query
        .page_size
        .unwrap_or(DEFAULT_PAGE_SIZE)
        .clamp(1, MAX_PAGE_SIZE);
    let start = ((page - 1) as usize).saturating_mul(page_size as usize);
    let rows = matched
        .iter()
        .skip(start)
        .take(page_size as usize)
        .map(|row| {
            let mut vo = to_route_vo(row);
            if !keywords.is_empty() {
                // 命中字段展示：字段名包含任一所搜关键字即可（多关键字 AND 命中由行级判断负责）
                let lower_keywords: Vec<String> =
                    keywords.iter().map(|kw| kw.to_lowercase()).collect();
                vo.hit_fields = row
                    .fields
                    .iter()
                    .filter(|field| {
                        let lower = field.to_lowercase();
                        lower_keywords.iter().any(|kw| lower.contains(kw))
                    })
                    .take(3)
                    .cloned()
                    .collect();
            }
            vo
        })
        .collect();

    Ok(UiamApiCatalogPageVo {
        total: matched.len() as u64,
        page,
        page_size,
        rows,
    })
}

/// # 目录统计（叠加当前筛选，忽略 state 条件）
///
/// 统计卡需要看到每个状态桶各自的数量，因此这里不套用列表默认隐藏 `retired` 的
/// 规则，也不应用 state 的 DTO/列条件；其余关键字、服务、模块、来源与列筛选照常生效。
pub async fn stats(raw: &HashMap<String, String>) -> Result<UiamApiCatalogStatsVo, SvcError> {
    let query = dto_from_raw(raw);
    let params = SearchParams::from_query(&column_filter_params(raw));
    let snapshot = snapshot().await;
    Ok(stats_of(&snapshot, &query, params.conds()))
}

fn stats_of(
    snapshot: &CatalogSnapshot,
    query: &UiamApiCatalogQuery,
    conds: &[FieldCond],
) -> UiamApiCatalogStatsVo {
    let svc = normalize(&query.svc);
    let module = normalize(&query.module);
    let method = normalize(&query.method).map(|value| value.to_ascii_uppercase());
    let keywords = normalize(&query.keyword)
        .map(|value| robotech::keyword::parse_keywords(&value))
        .unwrap_or_default();
    let source = normalize(&query.source);
    let filter = RowFilter {
        svc: svc.as_deref(),
        module: module.as_deref(),
        method: method.as_deref(),
        state: None,
        source: source.as_deref(),
        keywords: &keywords,
        conds,
        apply_state: false,
    };

    let mut total = 0u64;
    let mut typed = 0u64;
    let mut ok = 0u64;
    let mut uncovered = 0u64;
    let mut stale = 0u64;
    let mut unknown = 0u64;
    let mut drift = 0u64;
    let mut retired = 0u64;

    for row in snapshot.rows.iter().filter(|row| filter.matches(row)) {
        // 与概况同口径：漂移与退役不计入 total/typed，只进各自桶。
        if row.state == "drift" {
            drift += 1;
            continue;
        }
        if row.state == "retired" {
            retired += 1;
            continue;
        }
        total += 1;
        if row.source == "typed" {
            typed += 1;
        }
        match row.state.as_str() {
            "ok" => ok += 1,
            "uncovered" => uncovered += 1,
            "stale" => stale += 1,
            _ => unknown += 1,
        }
    }

    UiamApiCatalogStatsVo {
        total,
        typed,
        ok,
        uncovered,
        stale,
        unknown,
        drift,
        retired,
    }
}

/// 从原始查询串里摘出只属于列筛选的参数。
///
/// `SearchParams::from_query` 会把所有非 `_` 开头、带 `字段-op` / `字段-0` 的值都解析成
/// 列条件；DTO 自己的顶层参数（`svc`、`method`、`page` 等）已经由 [`dto_from_raw`] 处理，
/// 留在里面会被当成同名字段列条件再筛一次——大小写写法不一致时（如 `method=post` 与
/// 行上的 `POST`）会把结果全筛空，所以必须先剔除。
fn column_filter_params(raw: &HashMap<String, String>) -> HashMap<String, String> {
    const DTO_KEYS: [&str; 14] = [
        "svc",
        "module",
        "method",
        "keyword",
        "state",
        "source",
        "page",
        "pageSize",
        "page_size",
        "_page",
        "_size",
        "_keyword",
        "_orderBy",
        "_order_by",
    ];
    let mut filtered = raw.clone();
    for key in DTO_KEYS {
        filtered.remove(key);
    }
    filtered
}

/// 把扁平查询参数里 DTO 声明过的字段还原成 DTO。
///
/// `Query<HashMap<String, String>>` 是唯一提取器，因此按与 `Query<Dto>` 相同的
/// camelCase 参数名手工映射；列筛选的 `字段-op` / `字段-0` 与 `_orderBy` 不在这里，
/// 由 `SearchParams` 与 [`page_of`] 单独处理。
fn dto_from_raw(raw: &HashMap<String, String>) -> UiamApiCatalogQuery {
    let get = |key: &str| {
        raw.get(key)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    UiamApiCatalogQuery {
        svc: get("svc"),
        module: get("module"),
        method: get("method"),
        keyword: get("keyword"),
        state: get("state"),
        source: get("source"),
        page: get("page").and_then(|value| value.parse().ok()),
        page_size: get("pageSize")
            .or_else(|| get("page_size"))
            .and_then(|value| value.parse().ok()),
        order_by: get("_orderBy").or_else(|| get("_order_by")),
    }
}

/// 一次内存筛选的全部条件（列表与统计共用）
struct RowFilter<'a> {
    svc: Option<&'a str>,
    module: Option<&'a str>,
    method: Option<&'a str>,
    state: Option<&'a str>,
    source: Option<&'a str>,
    /// 已按统一口径解析的关键字列表（多关键字 AND）
    keywords: &'a [String],
    conds: &'a [FieldCond],
    /// 为 false 时忽略 state 的 DTO 与列条件（统计接口要看到全部状态桶）
    apply_state: bool,
}

impl RowFilter<'_> {
    fn matches(&self, row: &RouteRow) -> bool {
        if self.svc.is_some_and(|value| row.svc != value) {
            return false;
        }
        if self.module.is_some_and(|value| row.module != value) {
            return false;
        }
        if self.method.is_some_and(|value| row.method != value) {
            return false;
        }
        if self.apply_state && self.state.is_some_and(|value| row.state != value) {
            return false;
        }
        if self.source.is_some_and(|value| row.source != value) {
            return false;
        }
        if !self.keywords.is_empty() && !matches_keyword(row, self.keywords) {
            return false;
        }
        for cond in self.conds {
            if canonical_field(&cond.field) == "state" && !self.apply_state {
                continue;
            }
            if !matches_cond(row, cond) {
                return false;
            }
        }
        true
    }
}

/// 列筛选用到的字段名统一：camelCase / snake_case 都接受，统一成 snake_case 比较。
fn canonical_field(field: &str) -> String {
    let mut out = String::with_capacity(field.len() + 4);
    for (index, ch) in field.trim().chars().enumerate() {
        if ch.is_ascii_uppercase() {
            if index > 0 && !out.ends_with('_') {
                out.push('_');
            }
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

/// 取目录行上可筛选的字符串字段。
///
/// 外层 `None` 表示字段不在目录模型里（未知字段按框架约定静默忽略）；内层 `None`
/// 表示字段存在但可为空（如 `access_policy` / `registry_svc` / `summary`）。
fn field_slot<'a>(row: &'a RouteRow, field: &str) -> Option<Option<&'a str>> {
    Some(match field {
        "svc" => Some(row.svc.as_str()),
        "module" => Some(row.module.as_str()),
        "method" => Some(row.method.as_str()),
        "shape" => Some(row.shape.as_str()),
        "template" => Some(row.template.as_str()),
        "operation_id" => Some(row.operation_id.as_str()),
        "summary" => row.summary.as_deref(),
        "source" => Some(row.source.as_str()),
        "state" => Some(row.state.as_str()),
        "access_policy" => row.access_policy.as_deref(),
        "registry_svc" => row.registry_svc.as_deref(),
        _ => return None,
    })
}

/// 内存版 `FieldCond` 匹配：覆盖列筛选实际会发出的 eq/ne/ct/sw/ew/nk/ol/il/ni/空值/范围。
fn matches_cond(row: &RouteRow, cond: &FieldCond) -> bool {
    let field = canonical_field(&cond.field);
    let Some(slot) = field_slot(row, &field) else {
        return true;
    };
    if matches!(cond.op, FieldOp::At) {
        return true;
    }
    if matches!(cond.op, FieldOp::Af) {
        return false;
    }
    let empty = slot.is_none_or(|value| value.is_empty());
    match cond.op {
        FieldOp::Nl => return slot.is_none(),
        FieldOp::Nn => return slot.is_some(),
        FieldOp::Ey => return empty,
        FieldOp::Ny => return !empty,
        _ => {}
    }
    let values: Vec<&str> = cond
        .values
        .iter()
        .map(String::as_str)
        .filter(|value| !value.is_empty())
        .collect();
    if values.is_empty() {
        return true;
    }
    let Some(actual) = slot else {
        return false;
    };
    let norm = |text: &str| {
        if cond.ignore_case {
            text.to_lowercase()
        } else {
            text.to_string()
        }
    };
    let actual = norm(actual);
    let values: Vec<String> = values.iter().map(|value| norm(value)).collect();
    let first = values[0].as_str();
    match cond.op {
        FieldOp::Eq => actual == first,
        FieldOp::Ne => actual != first,
        FieldOp::Ct => actual.contains(first),
        FieldOp::Sw => actual.starts_with(first),
        FieldOp::Ew => actual.ends_with(first),
        FieldOp::Nk => !actual.contains(first),
        FieldOp::Ol => values.iter().any(|value| actual.contains(value)),
        FieldOp::Il => values.iter().any(|value| actual == *value),
        FieldOp::Ni => !values.iter().any(|value| actual == *value),
        FieldOp::Gt => actual.as_str() > first,
        FieldOp::Ge => actual.as_str() >= first,
        FieldOp::Lt => actual.as_str() < first,
        FieldOp::Le => actual.as_str() <= first,
        FieldOp::Bt => {
            if values.len() >= 2 {
                actual.as_str() >= first && actual.as_str() <= values[1].as_str()
            } else {
                actual.as_str() >= first
            }
        }
        FieldOp::Nb => {
            if values.len() >= 2 {
                !(actual.as_str() >= first && actual.as_str() <= values[1].as_str())
            } else {
                actual.as_str() < first
            }
        }
        _ => true,
    }
}

/// 多字段排序：`字段:asc,字段:desc`，未写方向按升序；未知字段忽略。
fn parse_order_by(expr: Option<&str>) -> Vec<(String, bool)> {
    let Some(expr) = expr else {
        return Vec::new();
    };
    let mut sorts = Vec::new();
    for part in expr.split(',') {
        let mut pieces = part.split(':');
        let field = pieces.next().unwrap_or("").trim();
        if field.is_empty() {
            continue;
        }
        let desc = matches!(
            pieces.next().map(|value| value.trim().to_ascii_lowercase()).as_deref(),
            Some("desc")
        );
        let field = canonical_field(field);
        if !sorts.iter().any(|(existing, _): &(String, bool)| existing == &field) {
            sorts.push((field, desc));
        }
        if sorts.len() >= 6 {
            break;
        }
    }
    sorts
}

fn sort_rows(rows: &mut [&RouteRow], order_by: Option<&str>) {
    let sorts = parse_order_by(order_by);
    if sorts.is_empty() {
        return;
    }
    rows.sort_by(|left, right| {
        for (field, desc) in &sorts {
            let Some(left_slot) = field_slot(left, field) else {
                continue;
            };
            let Some(right_slot) = field_slot(right, field) else {
                continue;
            };
            let ordering = match (left_slot, right_slot) {
                (None, None) => CmpOrdering::Equal,
                (None, Some(_)) => CmpOrdering::Less,
                (Some(_), None) => CmpOrdering::Greater,
                (Some(a), Some(b)) => a
                    .to_lowercase()
                    .cmp(&b.to_lowercase())
                    .then_with(|| a.cmp(b)),
            };
            let ordering = if *desc { ordering.reverse() } else { ordering };
            if ordering != CmpOrdering::Equal {
                return ordering;
            }
        }
        // 稳定兜底：用户排序未覆盖的维度按目录原始顺序（服务、形状、方法）分页稳定。
        left.svc
            .cmp(&right.svc)
            .then_with(|| left.shape.cmp(&right.shape))
            .then_with(|| left.method.cmp(&right.method))
    });
}

/// 关键字命中：路径、操作标识、摘要、标签、模块名、字段名
///
/// 多关键字 AND：每个关键字都要在任一所搜字段中命中（`keywords` 由
/// `robotech::keyword::parse_keywords` 解析，大小写不敏感）。
fn matches_keyword(row: &RouteRow, keywords: &[String]) -> bool {
    if keywords.is_empty() {
        return true;
    }
    let mut haystack = String::with_capacity(
        row.template.len()
            + row.operation_id.len()
            + row.summary.as_deref().map_or(0, str::len)
            + row.module.len()
            + row.fields.iter().map(String::len).sum::<usize>()
            + row.tags.iter().map(String::len).sum::<usize>()
            + 8,
    );
    haystack.push_str(&row.template);
    haystack.push('\n');
    haystack.push_str(&row.operation_id);
    haystack.push('\n');
    if let Some(summary) = row.summary.as_deref() {
        haystack.push_str(summary);
        haystack.push('\n');
    }
    haystack.push_str(&row.module);
    for tag in &row.tags {
        haystack.push('\n');
        haystack.push_str(tag);
    }
    for field in &row.fields {
        haystack.push('\n');
        haystack.push_str(field);
    }
    robotech::keyword::matches_keyword_tokens(&haystack.to_lowercase(), keywords)
}

/// # 单个操作的完整契约
pub async fn detail(query: UiamApiDetailQuery) -> Result<UiamApiDetailVo, SvcError> {
    let snapshot = snapshot().await;
    let method = query.method.trim().to_ascii_uppercase();
    let wanted_shape = route_shape(query.shape.trim());
    let svc = normalize(&query.svc);

    let candidates: Vec<&RouteRow> = snapshot
        .rows
        .iter()
        .filter(|row| row.method == method)
        .filter(|row| row.shape == wanted_shape || row.template == query.shape.trim())
        .filter(|row| svc.as_deref().is_none_or(|value| row.svc == value))
        .collect();

    let row = match candidates.as_slice() {
        [] => {
            return Err(SvcError::NotFound(format!(
                "目录里没有 {method} {wanted_shape}"
            )));
        }
        [only] => *only,
        many => {
            let services: Vec<&str> = many.iter().map(|row| row.svc.as_str()).collect();
            return Err(runtime_error(format!(
                "{method} {wanted_shape} 在多个服务里同名（{}），请指定 svc",
                services.join(", ")
            )));
        }
    };

    // 注解漂移没有 `paths` 节点可给：它恰恰是「有注解、没有路由」的那一类，
    // 直接给一个能读的说明节点，比抛「代码里没有对应操作」更接近事实。
    if row.state == "drift" {
        return Ok(UiamApiDetailVo {
            svc: row.svc.clone(),
            operation_id: row.operation_id.clone(),
            method: row.method.clone(),
            shape: row.shape.clone(),
            template: row.template.clone(),
            state: row.state.clone(),
            access_policy: None,
            operation: serde_json::json!({
                "summary": "注解漂移：该路径没有注册到路由表",
                "description": "`#[utoipa::path]` 声明了这个操作，但 `#[router]` 没有注册同一个 \
                                (方法, 路径)。网关会按前缀转发到本服务，但服务里没有这条路由，\
                                实际结果是 404；文档却在说它存在。处理方式二选一：补齐路由注册，\
                                或删掉这个 `#[utoipa::path]`。",
                "x-robotech": {
                    "operationId": row.operation_id,
                    "state": "drift",
                },
            }),
            schemas: Default::default(),
        });
    }

    let operation = snapshot
        .services
        .iter()
        .find(|service| service.key == row.svc)
        .and_then(|service| service.doc.as_ref())
        .and_then(|doc| doc.get("paths"))
        .and_then(|paths| paths.get(&row.template))
        .and_then(|item| item.get(row.method.to_lowercase().as_str()))
        .cloned()
        .ok_or_else(|| {
            runtime_error(format!(
                "{} {} 只在登记表里存在，代码里没有对应操作",
                row.method, row.template
            ))
        })?;

    let schemas = snapshot
        .services
        .iter()
        .find(|service| service.key == row.svc)
        .and_then(|service| service.doc.as_ref())
        .map(|doc| collect_schemas(doc, &operation))
        .unwrap_or_default();

    Ok(UiamApiDetailVo {
        svc: row.svc.clone(),
        operation_id: row.operation_id.clone(),
        method: row.method.clone(),
        shape: row.shape.clone(),
        template: row.template.clone(),
        state: row.state.clone(),
        access_policy: row.access_policy.clone(),
        operation,
        schemas,
    })
}

/// 详情里随附的 schema 上限。一个操作的 `$ref` 闭包通常 5~20 个；到了 120 说明
/// 这个服务把 schema 图连成了一大片，再往里拉就把详情接口变成整份文档下载了。
const MAX_DETAIL_SCHEMAS: usize = 120;

/// # 取该操作引用到的 schema 闭包
///
/// 只挑 `operation` 里 `$ref` 递归可达的那几个 `components.schemas`，而不是整套
/// 文档：`/uiam/api-catalog/detail` 的响应要能直接渲染成字段表，又不该有几百 KB。
/// 环由 `wanted` 集合天然断掉（同一名字只展开一次）。
fn collect_schemas(
    doc: &serde_json::Value,
    operation: &serde_json::Value,
) -> BTreeMap<String, serde_json::Value> {
    let Some(components) = doc
        .get("components")
        .and_then(|value| value.get("schemas"))
        .and_then(|value| value.as_object())
    else {
        return BTreeMap::new();
    };

    let mut queue = Vec::new();
    collect_ref_names(operation, &mut queue);

    let mut wanted = BTreeSet::new();
    while let Some(name) = queue.pop() {
        if wanted.len() >= MAX_DETAIL_SCHEMAS {
            break;
        }
        if !wanted.insert(name.clone()) {
            continue;
        }
        if let Some(schema) = components.get(&name) {
            collect_ref_names(schema, &mut queue);
        }
    }

    wanted
        .into_iter()
        .filter_map(|name| {
            components
                .get(&name)
                .map(|schema| (name.clone(), schema.clone()))
        })
        .collect()
}

/// 收集 JSON 里所有 `$ref` 指向的本文档 schema 名，其余 `$ref`（外部文件、
/// 参数、响应组件）忽略——它们不在 `components.schemas` 里，取了也是空。
fn collect_ref_names(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::Object(map) => {
            if let Some(name) = map
                .get("$ref")
                .and_then(|value| value.as_str())
                .and_then(|value| value.strip_prefix("#/components/schemas/"))
            {
                out.push(name.to_string());
            }
            for child in map.values() {
                collect_ref_names(child, out);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                collect_ref_names(item, out);
            }
        }
        _ => {}
    }
}

fn normalize(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn to_route_vo(row: &RouteRow) -> UiamApiRouteVo {
    UiamApiRouteVo {
        svc: row.svc.clone(),
        module: row.module.clone(),
        method: row.method.clone(),
        shape: row.shape.clone(),
        template: row.template.clone(),
        operation_id: row.operation_id.clone(),
        summary: row.summary.clone(),
        tags: row.tags.clone(),
        source: row.source.clone(),
        state: row.state.clone(),
        access_policy: row.access_policy.clone(),
        hit_fields: Vec::new(),
    }
}

fn overview_of(snapshot: &CatalogSnapshot) -> UiamApiCatalogOverviewVo {
    let mut total = 0u64;
    let mut typed = 0u64;
    let mut placeholder = 0u64;
    let mut ok = 0u64;
    let mut uncovered = 0u64;
    let mut stale = 0u64;
    let mut unknown = 0u64;
    let mut drift = 0u64;
    let mut retired = 0u64;

    for row in &snapshot.rows {
        // 漂移行是「文档说有、运行期没有」，不计入接口总数与覆盖率分母：
        // 把它们算进去会让覆盖率变得比实际乐观，也说不清"这个服务有多少接口"。
        if row.state == "drift" {
            drift += 1;
            continue;
        }
        // `retired` 是已停用的墓碑：留着可查是为了审计，但它既不是现存接口，
        // 也不是待办，接口数/覆盖率都不能算它。
        if row.state == "retired" {
            retired += 1;
            continue;
        }
        total += 1;
        match row.source.as_str() {
            "typed" => typed += 1,
            "route" => placeholder += 1,
            _ => {}
        }
        match row.state.as_str() {
            "ok" => ok += 1,
            "uncovered" => uncovered += 1,
            "stale" => stale += 1,
            _ => unknown += 1,
        }
    }

    // 按服务统计一律从**对账后的全量行**里数：只在登记表里的 stale 行不在
    // 服务自己的 rows 里，若按服务 rows 数，stale 会永远为 0。
    let services = snapshot
        .services
        .iter()
        .map(|service| {
            let rows = snapshot.rows.iter().filter(|row| row.svc == service.key);
            let mut view = UiamApiServiceVo {
                key: service.key.clone(),
                title: service.title.clone(),
                version: service.version.clone(),
                reachable: service.error.is_none(),
                error: service.error.clone(),
                registry_svc: None,
                total: 0,
                typed: 0,
                placeholder: 0,
                stale: 0,
                uncovered: 0,
                ok: 0,
                unknown: 0,
                drift: service.drift_rows.len() as u64,
                retired: 0,
            };
            // 登记归属取出现最多的 svc_code：同一个前缀下的行必然同属一个服务，
            // 万一登记数据里混了别的 svc_code，多数派才是这个服务的名字。
            let mut label_counts: HashMap<&str, u64> = HashMap::new();
            for row in rows {
                if row.state == "drift" {
                    continue;
                }
                if row.state == "retired" {
                    view.retired += 1;
                    continue;
                }
                view.total += 1;
                match row.source.as_str() {
                    "typed" => view.typed += 1,
                    "route" => view.placeholder += 1,
                    _ => {}
                }
                match row.state.as_str() {
                    "ok" => view.ok += 1,
                    "stale" => view.stale += 1,
                    "uncovered" => view.uncovered += 1,
                    "unknown" => view.unknown += 1,
                    _ => {}
                }
                if let Some(label) = row.registry_svc.as_deref() {
                    *label_counts.entry(label).or_default() += 1;
                }
            }
            view.registry_svc = label_counts
                .into_iter()
                .max_by_key(|(_, count)| *count)
                .map(|(label, _)| label.to_string());
            view
        })
        .collect();

    UiamApiCatalogOverviewVo {
        generated_at: snapshot.generated_at,
        age_ms: now_ms().saturating_sub(snapshot.generated_at),
        registry_error: snapshot.registry_error.clone(),
        services,
        total,
        typed,
        placeholder,
        coverage: if total == 0 {
            0.0
        } else {
            typed as f64 / total as f64
        },
        ok,
        uncovered,
        drift,
        stale,
        unknown,
        retired,
    }
}

/// # 初始化 / 热更新
///
/// 由 `main::setup` 调用：`[api.*]` 里每个条目就是一个要纳管的服务，
/// `key` 同时是网关的 `svc_code`。客户端在这里建一次，重建快照时只复用。
///
/// uiam 自己不出现在 `[api]` 里（它用进程内文档），所以这里只关心别人。
pub async fn setup(api: &HashMap<String, ApiClientConfig>) {
    let mut keys: Vec<&String> = api.keys().collect();
    keys.sort();
    // 建客户端会各自预热门服务发现（失败只告警）。串行时 12 次预热就是 12 次
    // 注册中心往返，注册中心不可达时启动会被拖成分钟级，所以并发建。
    let mut set = tokio::task::JoinSet::new();
    for key in keys {
        let Some(config) = api.get(key) else {
            continue;
        };
        let key = key.clone();
        let config = config.clone();
        set.spawn(async move {
            let client = Arc::new(FeignApiClient::new(config).await);
            (key, client)
        });
    }
    let mut clients = Vec::with_capacity(api.len());
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok(entry) => clients.push(entry),
            Err(error) => warn!(%error, "建 API 客户端任务异常退出"),
        }
    }
    clients.sort_by(|a, b| a.0.cmp(&b.0));
    CLIENTS.store(Arc::new(clients));

    match api.get("adm") {
        Some(config) => ADM_CLIENT.store(Some(Arc::new(FeignApiClient::new(config.clone()).await))),
        None => ADM_CLIENT.store(None),
    }

    // 配置变了，旧快照里的地址可能已经失效
    SNAPSHOT.store(None);
}

/// 重建快照：拉所有服务的契约 + 一次登记表，然后对账
async fn build() -> CatalogSnapshot {
    let mut services = vec![self_doc()];
    let mut registry_error = None;
    let mut registry: HashMap<String, RegistryRow> = HashMap::new();
    // 登记表里的墓碑行：`state='stale'` 由 perm-sync 停用后写入，路由已经从代码里退场。
    // 它们**不进 `registry`**（进去就会被判成 stale），而是单独成 `retired` 态：可查、可见，
    // 但不计入接口数、覆盖率与任何告警口径——审计与「待办」必须分开。
    let mut retired_rows: Vec<RouteRow> = Vec::new();

    let clients = CLIENTS.load();
    // 并发拉：串行时 12 个服务各自的超时会叠加（最坏 20 秒以上），而它们互不依赖。
    // 每跳自带 timeout，整轮耗时由最慢的一跳决定。
    let mut set = tokio::task::JoinSet::new();
    for (key, client) in clients.iter() {
        if key == &services[0].key {
            // 自己在清单里，再走一遍 HTTP 没有意义
            continue;
        }
        let key = key.clone();
        let client = Arc::clone(client);
        set.spawn(async move { fetch_service(&key, &client).await });
    }
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok(service) => services.push(service),
            Err(error) => warn!(%error, "契约拉取任务异常退出"),
        }
    }
    // 完成顺序不确定，排一次，服务下拉与统计才稳定
    services[1..].sort_by(|a, b| a.key.cmp(&b.key));

    match fetch_registry().await {
        Ok(rows) => {
            for row in rows {
                // `state='stale'` 是 perm-sync 停用后留下的墓碑行：路由已从代码和数据里
                // 退场，登记表保留它只为审计。放进 `registry` 会让它被当成「已声明」（判 ok）
                // 或「登记有、代码无」（判 stale），两种都错——所以单独收进 `retired_rows`。
                if row.state == "stale" {
                    retired_rows.push(RouteRow {
                        // 归到路径前缀下，和同服务的其它行排在一起
                        svc: prefix_of(&row.path_template)
                            .unwrap_or_else(|| row.svc_code.clone()),
                        module: module_of(&row.path_template).to_string(),
                        method: row.method.clone(),
                        shape: row.route_shape.clone(),
                        template: row.path_template.clone(),
                        operation_id: format!("{}:{}", row.method, row.route_shape),
                        summary: None,
                        tags: Vec::new(),
                        source: "registry".to_string(),
                        state: "retired".to_string(),
                        access_policy: Some(row.access_policy.clone()),
                        registry_svc: Some(row.svc_code.clone()),
                        fields: Vec::new(),
                    });
                    continue;
                }
                let operation_id = format!("{}:{}", row.method, row.route_shape);
                if let Some(previous) = registry.insert(operation_id.clone(), row.clone()) {
                    // 同一个形状被两个 svc_code 登记：网关按前缀只会路由到其中一个，
                    // 出现即说明登记数据有重叠，保留先到的并留痕。
                    warn!(
                        operation_id = %operation_id,
                        kept = %previous.svc_code,
                        dropped = %row.svc_code,
                        "登记表里同一操作被多个服务登记"
                    );
                }
            }
        }
        Err(error) => {
            warn!(%error, "拉取路由登记表失败，三态退化为 unknown");
            registry_error = Some(error);
        }
    }

    if !retired_rows.is_empty() {
        info!(
            retired = retired_rows.len(),
            "登记表里的停用墓碑行单列为 retired：可查可见，不计入接口数与告警"
        );
    }

    let mut rows = reconcile(services.as_mut_slice(), &registry, registry_error.is_some());
    // 墓碑行排最后：默认分页不展示它们，只有显式按 `state=retired` 查才看得到
    rows.extend(retired_rows);
    rows.sort_by(|a, b| (&a.svc, &a.shape, &a.method).cmp(&(&b.svc, &b.shape, &b.method)));

    CatalogSnapshot {
        generated_at: now_ms(),
        registry_error,
        services,
        rows,
    }
}

/// 本服务的契约：进程内取，不发 HTTP
fn self_doc() -> ServiceDoc {
    let doc = contract_doc();
    let value: serde_json::Value =
        serde_json::from_str(doc.json()).unwrap_or(serde_json::json!({}));
    let rows = rows_of(&value, doc.service());
    let drift_rows = drift_rows_of(&value, doc.service());
    ServiceDoc {
        key: doc.service().to_string(),
        title: title_of(&value),
        version: version_of(&value),
        error: None,
        framework_ids: framework_ids_of(&value),
        doc: Some(value),
        rows,
        drift_rows,
    }
}

/// 拉一个服务的机器契约
///
/// 走 `/_meta/contract`（overlay 内网、不出网关、不带也不判身份），与
/// `/{svc}/openapi.json` 是同一份字节。`key` 只用于回填归属，不再拼路径。
async fn fetch_service(key: &str, client: &FeignApiClient) -> ServiceDoc {
    let path = robotech::web::CONTRACT_PATH;
    match client
        .get_bytes::<()>(&path, None, None)
        .await
        .map_err(|error| format!("{error}"))
    {
        Ok(bytes) => match serde_json::from_slice::<serde_json::Value>(&bytes) {
            Ok(value) => {
                // 结构版本先对齐再解析：旧二进制产出的契约如果少了 `x-robotech` 段，
                // 静默解析的结果是「服务可达、0 条路由」，比报错更难查。
                if let Err(error) = contract_identity(&value) {
                    return ServiceDoc::failed(key, error);
                }
                let rows = rows_of(&value, key);
                let drift_rows = drift_rows_of(&value, key);
                ServiceDoc {
                    key: key.to_string(),
                    title: title_of(&value),
                    version: version_of(&value),
                    error: None,
                    framework_ids: framework_ids_of(&value),
                    doc: Some(value),
                    rows,
                    drift_rows,
                }
            }
            Err(error) => ServiceDoc::failed(key, format!("契约不是合法 JSON: {error}")),
        },
        Err(error) => ServiceDoc::failed(key, error),
    }
}

impl ServiceDoc {
    fn failed(key: &str, error: String) -> Self {
        Self {
            key: key.to_string(),
            title: String::new(),
            version: String::new(),
            error: Some(error),
            framework_ids: BTreeSet::new(),
            doc: None,
            rows: Vec::new(),
            drift_rows: Vec::new(),
        }
    }
}

/// 拉权限登记表（经 `[api.adm]`）
async fn fetch_registry() -> Result<Vec<RegistryRow>, String> {
    let client = ADM_CLIENT
        .load_full()
        .ok_or_else(|| "未配置 [api.adm]，无法对账权限登记表".to_string())?;
    let response: robotech::api::Ro<Vec<RegistryRow>> = client
        .request::<(), Vec<RegistryRow>>(
            reqwest::Method::GET,
            "/adm/route-registry/rows",
            None,
            None,
            None,
        )
        .await
        .map_err(|error| format!("调用 adm 登记表接口失败: {error}"))?;
    if response.result != robotech::api::RoResult::Success {
        return Err(format!("adm 拒绝导出登记表: {}", response.msg));
    }
    response
        .extra
        .ok_or_else(|| "adm 未返回登记表数据".to_string())
}

/// 把契约行与登记表行合成三态，并补出只在登记表里的 stale 行
///
/// 登记表以 `operationId`（`{方法}:{形状}`）为键，不看 `svc_code`：形状带服务
/// 前缀，已全局唯一，而 `svc_code` 是另一套命名空间（见模块注释）。
fn reconcile(
    services: &mut [ServiceDoc],
    registry: &HashMap<String, RegistryRow>,
    registry_unavailable: bool,
) -> Vec<RouteRow> {
    let mut all: Vec<RouteRow> = Vec::new();
    let mut seen: HashMap<String, ()> = HashMap::new();

    for service in services.iter_mut() {
        for row in service.rows.iter_mut() {
            seen.insert(row.operation_id.clone(), ());
            match registry.get(&row.operation_id) {
                Some(entry) => {
                    row.state = "ok".to_string();
                    row.access_policy = Some(entry.access_policy.clone());
                    row.registry_svc = Some(entry.svc_code.clone());
                }
                None if registry_unavailable => row.state = "unknown".to_string(),
                None => row.state = "uncovered".to_string(),
            }
        }
        all.extend(service.rows.iter().cloned());
    }

    // 已判漂移的操作要先算进 `seen`：它的路径在文档里出现过，不该再被当成
    // 「登记有、代码无」的 stale 重复出现一次——漂移比 stale 更精确。
    for service in services.iter() {
        for row in &service.drift_rows {
            seen.insert(row.operation_id.clone(), ());
        }
    }

    if !registry_unavailable {
        // 框架端点没有业务 paths，但确实存在；登记了它们不算漂移
        let framework: BTreeSet<&String> = services
            .iter()
            .flat_map(|service| service.framework_ids.iter())
            .collect();
        let mut stale: Vec<&RegistryRow> = registry
            .iter()
            .filter(|(operation_id, _)| {
                !seen.contains_key(*operation_id) && !framework.contains(*operation_id)
            })
            .map(|(_, row)| row)
            .collect();
        stale.sort_by(|a, b| (&a.route_shape, &a.method).cmp(&(&b.route_shape, &b.method)));
        for row in stale {
            all.push(RouteRow {
                // 归到路径前缀下，才能和同服务的其它行排在一起；前缀缺失才退回 svc_code
                svc: prefix_of(&row.path_template).unwrap_or_else(|| row.svc_code.clone()),
                module: module_of(&row.path_template).to_string(),
                method: row.method.clone(),
                shape: row.route_shape.clone(),
                template: row.path_template.clone(),
                operation_id: format!("{}:{}", row.method, row.route_shape),
                summary: None,
                tags: Vec::new(),
                source: "registry".to_string(),
                state: "stale".to_string(),
                access_policy: Some(row.access_policy.clone()),
                registry_svc: Some(row.svc_code.clone()),
                // 只在登记表里的行没有文档，自然没有字段名
                fields: Vec::new(),
            });
        }
    }

    // 注解漂移：文档里有、路由表里没有。它们不参与三态对账（对账只会把它们判成
    // uncovered，看不出「注解写了路由却没注册」），直接以 `drift` 入列。
    //
    for service in services.iter() {
        all.extend(service.drift_rows.iter().cloned());
    }

    all
}

/// 展开 OpenAPI 的 `paths` 成行
fn rows_of(doc: &serde_json::Value, svc: &str) -> Vec<RouteRow> {
    let Some(paths) = doc.get("paths").and_then(|value| value.as_object()) else {
        return Vec::new();
    };
    let schemas = doc
        .get("components")
        .and_then(|value| value.get("schemas"))
        .and_then(|value| value.as_object())
        .cloned()
        .unwrap_or_default();
    // 字段闭包按 schema 名记忆：2926 条操作大量复用同一批 Vo，逐条重算是浪费
    let mut field_cache: HashMap<String, BTreeSet<String>> = HashMap::new();
    let mut rows = Vec::new();
    for (template, item) in paths {
        let Some(operations) = item.as_object() else {
            continue;
        };
        for (method, operation) in operations {
            // `paths` 里可能混入 `parameters` / `summary` 这类键，不是操作
            let method = method.to_ascii_uppercase();
            if !matches!(
                method.as_str(),
                "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
            ) {
                continue;
            }
            let extension = operation.get("x-robotech");
            let shape = extension
                .and_then(|value| value.get("shape"))
                .and_then(|value| value.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| route_shape(template));
            let tags = operation
                .get("tags")
                .and_then(|value| value.as_array())
                .map(|tags| {
                    tags.iter()
                        .filter_map(|tag| tag.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            rows.push(RouteRow {
                svc: svc.to_string(),
                module: module_of(template).to_string(),
                method: method.clone(),
                shape: shape.clone(),
                template: template.clone(),
                operation_id: format!("{method}:{shape}"),
                summary: operation
                    .get("summary")
                    .and_then(|value| value.as_str())
                    .map(str::to_string),
                tags,
                source: extension
                    .and_then(|value| value.get("source"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("route")
                    .to_string(),
                state: String::new(),
                access_policy: None,
                registry_svc: None,
                fields: operation_fields(operation, &schemas, &mut field_cache),
            });
        }
    }
    rows
}

/// 一个操作可达的字段名
///
/// 只看三处：参数、请求体、响应。响应里 `Ro<T>` 这类壳的字段（`code`/`msg`）
/// 会进来，这是想要的——它们确实是这个接口的字段。
fn operation_fields(
    operation: &serde_json::Value,
    schemas: &serde_json::Map<String, serde_json::Value>,
    cache: &mut HashMap<String, BTreeSet<String>>,
) -> Vec<String> {
    let mut visiting: BTreeSet<String> = BTreeSet::new();
    let mut names: BTreeSet<String> = BTreeSet::new();
    let mut walk = |node: &serde_json::Value, names: &mut BTreeSet<String>| {
        collect_fields(node, schemas, cache, &mut visiting, names);
    };
    if let Some(parameters) = operation.get("parameters").and_then(|value| value.as_array()) {
        for parameter in parameters {
            if let Some(schema) = parameter.get("schema") {
                walk(schema, &mut names);
            }
        }
    }
    if let Some(body) = operation.get("requestBody") {
        for schema in content_schemas(body) {
            walk(&schema, &mut names);
        }
    }
    if let Some(responses) = operation.get("responses").and_then(|value| value.as_object()) {
        for response in responses.values() {
            for schema in content_schemas(response) {
                walk(&schema, &mut names);
            }
        }
    }
    names.into_iter().take(MAX_OPERATION_FIELDS).collect()
}

/// `content` 下各媒体类型的 schema
fn content_schemas(node: &serde_json::Value) -> Vec<serde_json::Value> {
    node.get("content")
        .and_then(|value| value.as_object())
        .map(|content| {
            content
                .values()
                .filter_map(|media| media.get("schema").cloned())
                .collect()
        })
        .unwrap_or_default()
}

/// 收集一个 schema 节点里的字段名（递归引用闭包，带环保护）
fn collect_fields(
    node: &serde_json::Value,
    schemas: &serde_json::Map<String, serde_json::Value>,
    cache: &mut HashMap<String, BTreeSet<String>>,
    visiting: &mut BTreeSet<String>,
    out: &mut BTreeSet<String>,
) {
    let Some(object) = node.as_object() else {
        return;
    };
    if let Some(reference) = object.get("$ref").and_then(|value| value.as_str()) {
        names_of_schema(reference, schemas, cache, visiting, out);
        return;
    }
    if let Some(properties) = object.get("properties").and_then(|value| value.as_object()) {
        for (key, child) in properties {
            out.insert(key.to_lowercase());
            collect_fields(child, schemas, cache, visiting, out);
        }
    }
    if let Some(items) = object.get("items") {
        collect_fields(items, schemas, cache, visiting, out);
    }
    for key in ["allOf", "anyOf", "oneOf"] {
        if let Some(branches) = object.get(key).and_then(|value| value.as_array()) {
            for branch in branches {
                collect_fields(branch, schemas, cache, visiting, out);
            }
        }
    }
}

/// 按引用名展开闭包，结果按名字记忆
fn names_of_schema(
    reference: &str,
    schemas: &serde_json::Map<String, serde_json::Value>,
    cache: &mut HashMap<String, BTreeSet<String>>,
    visiting: &mut BTreeSet<String>,
    out: &mut BTreeSet<String>,
) {
    let Some(name) = reference.strip_prefix("#/components/schemas/") else {
        return;
    };
    if let Some(hit) = cache.get(name) {
        out.extend(hit.iter().cloned());
        return;
    }
    // 自引用（树、链）在这里收敛：同一个名字在递归栈上就不再往里走
    if !visiting.insert(name.to_string()) {
        return;
    }
    let mut collected: BTreeSet<String> = BTreeSet::new();
    if let Some(target) = schemas.get(name) {
        collect_fields(target, schemas, cache, visiting, &mut collected);
    }
    visiting.remove(name);
    cache.insert(name.to_string(), collected.clone());
    out.extend(collected);
}

/// 展开框架报出的「文档有、路由表无」的注解漂移
///
/// 来源是契约文档 `x-robotech.unregistered`：服务在生成文档时拿 `#[utoipa::path]`
/// 的路径和 `#[router]` 的真实路由表比了一遍。这条事实**只有服务自己算得出来**——
/// 聚合侧只拿到 `paths`，看不到代码里的路由表，所以必须由文档带出来。
///
/// `paths` 是按路由表补齐过的，因此这类行不会出现在 [`rows_of`] 里；它们代表
/// 「注解写了一个没注册的路径」，`state` 直接定成 `drift`，不进登记表对账
/// （对账只会说它也 `uncovered`，掩盖掉真正的问题）。
fn drift_rows_of(doc: &serde_json::Value, svc: &str) -> Vec<RouteRow> {
    let Some(items) = doc
        .get("x-robotech")
        .and_then(|value| value.get("unregistered"))
        .and_then(|value| value.as_array())
    else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    for item in items {
        let Some(text) = item.as_str() else {
            continue;
        };
        // 形状固定是 "{方法} {路径}"
        let Some((method, template)) = text.split_once(' ') else {
            continue;
        };
        let method = method.to_ascii_uppercase();
        let shape = route_shape(template);
        rows.push(RouteRow {
            svc: svc.to_string(),
            module: module_of(template).to_string(),
            operation_id: format!("{method}:{shape}"),
            method,
            shape,
            template: template.to_string(),
            summary: None,
            tags: Vec::new(),
            source: "typed".to_string(),
            state: "drift".to_string(),
            access_policy: None,
            registry_svc: None,
            fields: Vec::new(),
        });
    }
    rows
}

fn module_of(template: &str) -> &str {    template
        .split('/')
        .nth(2)
        .filter(|segment| !segment.is_empty() && !segment.starts_with('{'))
        .unwrap_or("root")
}

/// 框架自述的端点，转成 `{方法}:{形状}`，与 `operationId` 同一族
fn framework_ids_of(doc: &serde_json::Value) -> BTreeSet<String> {
    doc.get("x-robotech")
        .and_then(|value| value.get("frameworkRoutes"))
        .and_then(|value| value.as_array())
        .map(|routes| {
            routes
                .iter()
                .filter_map(|route| {
                    let method = route.get("method")?.as_str()?.to_ascii_uppercase();
                    let shape = route
                        .get("shape")
                        .and_then(|value| value.as_str())
                        .or_else(|| route.get("template").and_then(|value| value.as_str()))
                        .map(|value| route_shape(value))?;
                    Some(format!("{method}:{shape}"))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 路径里的服务前缀：`/adm/user/{id}` → `adm`。第二个路径段就是服务键，
/// 与 `[api.*]` 的 `key`、契约文档的 `x-robotech.service` 同一个值。
fn prefix_of(template: &str) -> Option<String> {
    template
        .split('/')
        .nth(1)
        .filter(|segment| !segment.is_empty() && !segment.starts_with('{'))
        .map(str::to_string)
}

fn title_of(doc: &serde_json::Value) -> String {
    doc.get("info")
        .and_then(|info| info.get("title"))
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_string()
}

fn version_of(doc: &serde_json::Value) -> String {
    doc.get("info")
        .and_then(|info| info.get("version"))
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_string()
}

/// 校验对端契约的结构版本
///
/// 聚合器只认自己这一代的 `x-robotech` 语义。对端是旧框架二进制时，`paths` 还在、
/// `x-robotech` 却没有，`rows_of` 会读出 0 条——表现为「服务可达、路由 0 条」，
/// 这种静默失真比直接报错危险得多，所以在解析前就卡住。
fn contract_identity(doc: &serde_json::Value) -> Result<(), String> {
    let expected = robotech::web::CONTRACT_SCHEMA_VERSION;
    let meta = doc
        .get("x-robotech")
        .ok_or_else(|| format!("契约缺少 x-robotech 段（对端二进制早于契约结构版本 {expected}）"))?;
    let version = meta
        .get("contractVersion")
        .and_then(|value| value.as_u64())
        .ok_or_else(|| "契约缺少 x-robotech.contractVersion".to_string())?;
    if version != u64::from(expected) {
        return Err(format!(
            "契约结构版本 {version} 与聚合器期望的 {expected} 不一致，拒绝解析"
        ));
    }
    Ok(())
}

/// 预热：进程启动后拉一次，用户打开窗口时不必等
pub fn warm_up() {
    tokio::spawn(async {
        let _ = snapshot().await;
    });
}

/// 快照年龄上限，供测试与文档引用
pub const fn ttl() -> Duration {
    Duration::from_millis(SNAPSHOT_TTL_MS)
}

/// 汇总表：仅用于测试断言，避免测试里重复实现过滤逻辑
#[allow(dead_code)]
fn state_counts(rows: &[RouteRow]) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();
    for row in rows {
        *counts.entry(row.state.clone()).or_insert(0) += 1;
    }
    counts
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_doc() -> serde_json::Value {
        serde_json::json!({
            "info": { "title": "adm-svr", "version": "1.0.0" },
            "x-robotech": {
                "service": "adm",
                "contractVersion": 1,
                "frameworkRoutes": [
                    { "method": "GET", "template": "/_meta/contract", "shape": "/_meta/contract" },
                    { "method": "GET", "template": "/_meta/health", "shape": "/_meta/health" },
                    { "method": "GET", "template": "/adm/openapi.json", "shape": "/adm/openapi.json" }
                ]
            },
            "paths": {
                "/adm/user/{id}": {
                    "get": {
                        "operationId": "GET:/adm/user/{}",
                        "summary": "按 ID 查用户",
                        "tags": ["user"],
                        "x-robotech": { "shape": "/adm/user/{}", "module": "user", "source": "typed" }
                    }
                },
                "/adm/legacy": {
                    "post": {
                        "operationId": "POST:/adm/legacy",
                        "x-robotech": { "shape": "/adm/legacy", "module": "legacy", "source": "route" }
                    }
                }
            }
        })
    }

    /// 带注解漂移的文档：`paths` 只有一条，`x-robotech.unregistered` 报了两条
    /// 「有注解、没注册路由」的路径。
    fn drift_doc() -> serde_json::Value {
        serde_json::json!({
            "info": { "title": "adm 接口契约", "version": "1.0.0" },
            "x-robotech": {
                "service": "adm",
                "contractVersion": 1,
                "unregistered": ["GET /adm/ghost/{id}", "POST /adm/ghost/save"]
            },
            "paths": {
                "/adm/user/{id}": {
                    "get": {
                        "operationId": "GET:/adm/user/{}",
                        "x-robotech": { "shape": "/adm/user/{}", "module": "user", "source": "typed" }
                    }
                }
            }
        })
    }

    #[test]
    fn 注解漂移单独成行且不被三态对账抹平() {
        let doc = drift_doc();
        let drift_rows = drift_rows_of(&doc, "adm");
        let mut identified = drift_rows
            .iter()
            .map(|row| row.operation_id.clone())
            .collect::<Vec<_>>();
        identified.sort();
        assert_eq!(
            identified,
            vec![
                "GET:/adm/ghost/{}".to_string(),
                "POST:/adm/ghost/save".to_string()
            ]
        );
        assert!(drift_rows.iter().all(|row| row.state == "drift"));
        assert!(drift_rows.iter().all(|row| row.module == "ghost"));

        let mut services = vec![ServiceDoc {
            key: "adm".to_string(),
            title: String::new(),
            version: String::new(),
            error: None,
            doc: Some(doc.clone()),
            rows: rows_of(&doc, "adm"),
            framework_ids: BTreeSet::new(),
            drift_rows: drift_rows.clone(),
        }];
        // 登记表里也有同名操作：漂移行不该因此变成 ok
        let mut registry = HashMap::new();
        registry.insert(
            "GET:/adm/ghost/{}".to_string(),
            RegistryRow {
                svc_code: "adm-svr".to_string(),
                method: "GET".to_string(),
                route_shape: "/adm/ghost/{}".to_string(),
                path_template: "/adm/ghost/{id}".to_string(),
                access_policy: "authz".to_string(),
                state: "ok".to_string(),
            },
        );
        let rows = reconcile(services.as_mut_slice(), &registry, false);
        // 1 条 path + 2 条漂移；登记表里那条 ghost 已算进漂移，不再重复成 stale
        assert_eq!(rows.len(), 3, "1 条 path + 2 条漂移");
        for row in rows.iter().filter(|row| row.template.starts_with("/adm/ghost")) {
            assert_eq!(row.state, "drift");
            assert_eq!(row.access_policy, None);
        }
    }

    #[test]
    fn 概况把漂移数按服务与全局各数一遍() {
        let doc = drift_doc();
        let service = ServiceDoc {
            key: "adm".to_string(),
            title: String::new(),
            version: String::new(),
            error: None,
            doc: Some(doc.clone()),
            rows: rows_of(&doc, "adm"),
            framework_ids: BTreeSet::new(),
            drift_rows: drift_rows_of(&doc, "adm"),
        };
        let rows = reconcile(&mut [service.clone()], &HashMap::new(), false);
        let snapshot = CatalogSnapshot {
            generated_at: 0,
            registry_error: None,
            services: vec![service],
            rows,
        };
        let view = overview_of(&snapshot);
        assert_eq!(view.drift, 2);
        assert_eq!(view.services[0].drift, 2);
        assert_eq!(view.services[0].total, 1, "total 只数 path 行");
    }

    #[test]
    fn 展开路径得到行与操作标识() {
        let rows = rows_of(&sample_doc(), "adm");
        assert_eq!(rows.len(), 2);
        let get = rows
            .iter()
            .find(|row| row.method == "GET")
            .expect("应展开 GET");
        assert_eq!(get.operation_id, "GET:/adm/user/{}");
        assert_eq!(get.module, "user");
        assert_eq!(get.source, "typed");
        assert_eq!(get.tags, vec!["user".to_string()]);
        let post = rows
            .iter()
            .find(|row| row.method == "POST")
            .expect("应展开 POST");
        assert_eq!(post.summary, None);
        assert_eq!(post.source, "route");
    }

    #[test]
    fn 登记表命中即为绿_缺失为红() {
        let mut services = vec![ServiceDoc {
            key: "adm".to_string(),
            title: String::new(),
            version: String::new(),
            error: None,
            doc: Some(sample_doc()),
            rows: rows_of(&sample_doc(), "adm"),
            framework_ids: BTreeSet::new(),
            drift_rows: Vec::new(),
        }];
        let mut registry = HashMap::new();
        registry.insert(
            "GET:/adm/user/{}".to_string(),
            RegistryRow {
                svc_code: "adm-svr".to_string(),
                method: "GET".to_string(),
                route_shape: "/adm/user/{}".to_string(),
                path_template: "/adm/user/{id}".to_string(),
                access_policy: "authz".to_string(),
                state: "ok".to_string(),
            },
        );

        let rows = reconcile(services.as_mut_slice(), &registry, false);
        let get = rows.iter().find(|row| row.method == "GET").expect("GET 行");
        assert_eq!(get.state, "ok");
        assert_eq!(get.access_policy.as_deref(), Some("authz"));
        let post = rows
            .iter()
            .find(|row| row.method == "POST")
            .expect("POST 行");
        assert_eq!(post.state, "uncovered");
        assert_eq!(state_counts(&rows).get("ok"), Some(&1));
    }

    #[test]
    fn 只在登记表里的接口是灰的() {
        let mut services = vec![ServiceDoc {
            key: "adm".to_string(),
            title: String::new(),
            version: String::new(),
            error: None,
            doc: Some(sample_doc()),
            rows: rows_of(&sample_doc(), "adm"),
            framework_ids: BTreeSet::new(),
            drift_rows: Vec::new(),
        }];
        let mut registry = HashMap::new();
        registry.insert(
            "GET:/adm/user/{}".to_string(),
            RegistryRow {
                svc_code: "adm-svr".to_string(),
                method: "GET".to_string(),
                route_shape: "/adm/user/{}".to_string(),
                path_template: "/adm/user/{id}".to_string(),
                access_policy: "authz".to_string(),
                state: "ok".to_string(),
            },
        );
        registry.insert(
            "GET:/adm/gone".to_string(),
            RegistryRow {
                svc_code: "adm-svr".to_string(),
                method: "GET".to_string(),
                route_shape: "/adm/gone".to_string(),
                path_template: "/adm/gone".to_string(),
                access_policy: "authz".to_string(),
                state: "stale".to_string(),
            },
        );

        let rows = reconcile(services.as_mut_slice(), &registry, false);
        let stale = rows
            .iter()
            .filter(|row| row.state == "stale")
            .collect::<Vec<_>>();
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].source, "registry");
        assert_eq!(stale[0].operation_id, "GET:/adm/gone");
    }

    #[test]
    fn 登记表不可用时三态退化为未知() {
        let mut services = vec![ServiceDoc {
            key: "adm".to_string(),
            title: String::new(),
            version: String::new(),
            error: None,
            doc: Some(sample_doc()),
            rows: rows_of(&sample_doc(), "adm"),
            framework_ids: BTreeSet::new(),
            drift_rows: Vec::new(),
        }];
        let rows = reconcile(services.as_mut_slice(), &HashMap::new(), true);
        assert!(rows.iter().all(|row| row.state == "unknown"));
        assert_eq!(rows.len(), 2);
    }

    #[test]
    fn 路径形状与框架同算法() {
        assert_eq!(route_shape("/adm/user/{id}"), "/adm/user/{}");
        assert_eq!(route_shape("/adm/ws/{*rest}"), "/adm/ws/*");
    }

    // ── 端到端：真起一个 HTTP 服务，走完整「拉契约 + 拉登记表 + 对账」──────
    //
    // 不连数据库、不起真服务：假服务同时扮演「被纳管服务」与「adm」，
    // 这样 CLIENTS 与 ADM_CLIENT 两条真实链路都被走了一遍。

    fn catalog_row(
        method: &str,
        template: &str,
        state: &str,
        source: &str,
        access_policy: Option<&str>,
    ) -> RouteRow {
        let shape = route_shape(template);
        RouteRow {
            svc: "adm".to_string(),
            module: module_of(template).to_string(),
            method: method.to_string(),
            shape: shape.clone(),
            template: template.to_string(),
            operation_id: format!("{method}:{shape}"),
            summary: None,
            tags: Vec::new(),
            source: source.to_string(),
            state: state.to_string(),
            access_policy: access_policy.map(str::to_string),
            registry_svc: None,
            fields: Vec::new(),
        }
    }

    fn sample_snapshot() -> CatalogSnapshot {
        CatalogSnapshot {
            generated_at: 0,
            registry_error: None,
            services: Vec::new(),
            rows: vec![
                catalog_row("GET", "/adm/user/{id}", "ok", "typed", Some("authz")),
                catalog_row("POST", "/adm/legacy", "uncovered", "route", None),
                catalog_row("GET", "/adm/gone", "stale", "registry", Some("authn")),
                catalog_row("GET", "/adm/ghost", "drift", "typed", None),
                catalog_row("GET", "/adm/old", "retired", "typed", None),
            ],
        }
    }

    #[test]
    fn 列筛选按框架运算符匹配且忽略未知字段() {
        let snapshot = sample_snapshot();
        let conds = vec![
            FieldCond::new("method", FieldOp::Il, vec!["POST".to_string()], false),
            // 未知字段静默忽略，不影响其余条件
            FieldCond::new("not_a_column", FieldOp::Ct, vec!["x".to_string()], true),
        ];
        let result = page_of(
            &snapshot,
            &UiamApiCatalogQuery::default(),
            &conds,
            None,
        )
        .expect("按方法列筛选");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].template, "/adm/legacy");

        // 文本包含按忽略大小写匹配；state 列条件决定是否放开 retired 墓碑
        let conds = vec![
            FieldCond::new("template", FieldOp::Ct, vec!["GONE".to_string()], true),
            FieldCond::new("state", FieldOp::Il, vec!["stale".to_string()], false),
        ];
        let result = page_of(&snapshot, &UiamApiCatalogQuery::default(), &conds, None)
            .expect("按路径与状态列筛选");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].template, "/adm/gone");

        // 默认隐藏 retired；显式按 state 列选中 retired 才出现
        let result = page_of(&snapshot, &UiamApiCatalogQuery::default(), &[], None)
            .expect("默认列表");
        assert_eq!(result.total, 4, "ok + uncovered + stale + drift；retired 默认不出现");
        let conds = vec![FieldCond::new("state", FieldOp::Il, vec!["retired".to_string()], false)];
        let result = page_of(&snapshot, &UiamApiCatalogQuery::default(), &conds, None)
            .expect("筛选退役墓碑");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].template, "/adm/old");
    }

    #[test]
    fn 多字段排序按模板倒序且分页稳定() {
        let snapshot = sample_snapshot();
        let result = page_of(
            &snapshot,
            &UiamApiCatalogQuery::default(),
            &[],
            Some("template:desc,method:asc"),
        )
        .expect("按路径倒序");
        let templates: Vec<&str> = result.rows.iter().map(|row| row.template.as_str()).collect();
        assert_eq!(
            templates,
            vec!["/adm/user/{id}", "/adm/legacy", "/adm/gone", "/adm/ghost"]
        );
    }

    #[test]
    fn 统计桶忽略状态列且与概况同口径() {
        let snapshot = sample_snapshot();
        let query = UiamApiCatalogQuery::default();
        // 叠加了 state 条件也不影响统计：卡片需要同时看到全部状态桶
        let conds = vec![FieldCond::new(
            "state",
            FieldOp::Il,
            vec!["ok".to_string()],
            false,
        )];
        let stats = stats_of(&snapshot, &query, &conds);
        assert_eq!(stats.total, 3, "ok + uncovered + stale；drift/retired 不计入");
        assert_eq!(stats.typed, 1);
        assert_eq!(stats.ok, 1);
        assert_eq!(stats.uncovered, 1);
        assert_eq!(stats.stale, 1);
        assert_eq!(stats.drift, 1);
        assert_eq!(stats.retired, 1);
        assert_eq!(stats.unknown, 0);

        // 其它列筛选照常叠加
        let conds = vec![FieldCond::new(
            "access_policy",
            FieldOp::Il,
            vec!["authz".to_string()],
            false,
        )];
        let stats = stats_of(&snapshot, &query, &conds);
        assert_eq!(stats.total, 1);
        assert_eq!(stats.ok, 1);
        assert_eq!(stats.typed, 1);
    }

    #[test]
    fn dto顶层参数不参与列条件解析() {
        let mut raw = HashMap::new();
        raw.insert("method".to_string(), "post".to_string());
        raw.insert("method-op".to_string(), "il".to_string());
        raw.insert("method-0".to_string(), "POST".to_string());
        let params = SearchParams::from_query(&column_filter_params(&raw));
        assert_eq!(params.conds().len(), 1, "只保留 method 列筛选条件");
        assert_eq!(params.conds()[0].field, "method");
        assert_eq!(params.conds()[0].op, FieldOp::Il);
        let dto = dto_from_raw(&raw);
        assert_eq!(dto.method.as_deref(), Some("post"));
    }

    use axum::{Json, Router, routing::get};

    /// 两个端到端用例共写全局快照，必须串行
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    use robotech::api::{Ro, RoResult};

    async fn fake_server(contract: serde_json::Value, registry: serde_json::Value) -> String {
        let app = Router::new()
            .route(
                "/_meta/contract",
                get({
                    let contract = contract.clone();
                    move || {
                        let contract = contract.clone();
                        async move { Json(contract) }
                    }
                }),
            )
            .route(
                "/adm/route-registry/rows",
                get({
                    let registry = registry.clone();
                    move || {
                        let registry = registry.clone();
                        async move {
                            Json(Ro {
                                result: RoResult::Success,
                                msg: "ok".to_string(),
                                timestamp: 0,
                                extra: Some(registry),
                                detail: None,
                                code: None,
                            })
                        }
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("绑定随机端口");
        let addr = listener.local_addr().expect("取本地地址");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    fn simple(base_url: &str) -> robotech::api_client::ApiClientConfig {
        robotech::api_client::ApiClientConfig::Simple {
            base_url: base_url.to_string(),
            auth: None,
            timeout: Duration::from_secs(3),
        }
    }

    #[tokio::test]
    async fn 端到端_拉契约与登记表后三态成立() {
        let _guard = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
        let contract = sample_doc();
        let registry = serde_json::json!([
            {
                "svcCode": "adm-svr",
                "method": "GET",
                "routeShape": "/adm/user/{}",
                "pathTemplate": "/adm/user/{id}",
                "accessPolicy": "authz",
                "state": "ok"
            },
            {
                "svcCode": "adm-svr",
                "method": "GET",
                "routeShape": "/_meta/health",
                "pathTemplate": "/_meta/health",
                "accessPolicy": "authn",
                "state": "ok"
            },
            {
                "svcCode": "adm-svr",
                "method": "GET",
                "routeShape": "/adm/ghost",
                "pathTemplate": "/adm/ghost",
                "accessPolicy": "authn",
                "state": "stale"
            }
        ]);
        let base = fake_server(contract, registry).await;

        let mut api = HashMap::new();
        api.insert("adm".to_string(), simple(&base));
        setup(&api).await;

        let head = refresh().await.expect("重建快照");
        let adm = head
            .services
            .iter()
            .find(|item| item.key == "adm")
            .expect("应纳管 adm");
        assert!(adm.reachable, "假服务应可访问: {:?}", adm.error);
        assert_eq!(adm.total, 2, "adm 两条现存契约；登记表里的 stale 行按退役墓碑单列");
        assert_eq!(adm.uncovered, 1, "POST /adm/legacy 未登记");
        assert_eq!(adm.stale, 0, "登记表 state=stale 不再算失效声明");
        assert_eq!(adm.retired, 1, "登记表 state=stale 的行是退役墓碑");
        assert_eq!(
            adm.registry_svc.as_deref(),
            Some("adm-svr"),
            "登记归属是 svc_code，与路径前缀 adm 不是同一个名"
        );
        assert_eq!(head.registry_error, None);
        let everything = page(UiamApiCatalogQuery {
            page: Some(1),
            page_size: Some(MAX_PAGE_SIZE),
            ..Default::default()
        })
        .await
        .expect("取全量一页");
        assert!(
            !everything
                .rows
                .iter()
                .any(|row| row.operation_id == "GET:/_meta/health"),
            "框架自述端点在登记表里也不算漂移，且不该出现在业务目录里"
        );
        assert!(head.total >= 3, "uiam 自身路由也应出现在目录里");

        // 只看 adm：uiam 自身在本轮登记表里没有条目，会是红的，不该混进这条断言
        let page = page(UiamApiCatalogQuery {
            svc: Some("adm".to_string()),
            state: Some("uncovered".to_string()),
            ..Default::default()
        })
        .await
        .expect("按三态筛选");
        assert_eq!(page.total, 1);
        assert_eq!(page.rows[0].operation_id, "POST:/adm/legacy");

        let detail = detail(UiamApiDetailQuery {
            svc: Some("adm".to_string()),
            method: "GET".to_string(),
            shape: "/adm/user/{id}".to_string(),
        })
        .await
        .expect("按模板取详情");
        assert_eq!(detail.operation_id, "GET:/adm/user/{}");
        assert_eq!(detail.access_policy.as_deref(), Some("authz"));
        assert_eq!(detail.operation["summary"], "按 ID 查用户");
    }

    #[tokio::test]
    async fn 端到端_登记表拉不到时三态为未知但契约照常可用() {
        let _guard = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
        // 只提供契约，不提供登记表：模拟 adm 挂了
        let app = Router::new().route(
            "/_meta/contract",
            get({
                let contract = sample_doc();
                move || {
                    let contract = contract.clone();
                    async move { Json(contract) }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("绑定随机端口");
        let addr = listener.local_addr().expect("取本地地址");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut api = HashMap::new();
        api.insert("adm".to_string(), simple(&format!("http://{addr}")));
        setup(&api).await;

        let head = refresh().await.expect("重建快照");
        assert!(head.registry_error.is_some(), "应记录登记表失败原因");
        let adm = head
            .services
            .iter()
            .find(|item| item.key == "adm")
            .expect("应纳管 adm");
        assert_eq!(adm.total, 2, "契约仍然可用");
        assert_eq!(adm.uncovered, 0, "登记表没拉到，不能判成红的");
        assert_eq!(adm.stale, 0);
    }

    #[test]
    fn 详情只带引用闭包里的_schema() {
        let doc = serde_json::json!({
            "components": {
                "schemas": {
                    "RoUserVo": {
                        "type": "object",
                        "properties": {
                            "detail": { "$ref": "#/components/schemas/UserVo" }
                        }
                    },
                    "UserVo": {
                        "type": "object",
                        "properties": {
                            "org": { "allOf": [{ "$ref": "#/components/schemas/OrgVo" }] }
                        }
                    },
                    "OrgVo": { "type": "object" },
                    "Unrelated": { "type": "object" }
                }
            }
        });
        let operation = serde_json::json!({
            "responses": {
                "200": {
                    "content": {
                        "application/json": {
                            "schema": { "$ref": "#/components/schemas/RoUserVo" }
                        }
                    }
                }
            }
        });

        let schemas = collect_schemas(&doc, &operation);
        let names: Vec<&str> = schemas.keys().map(String::as_str).collect();
        assert_eq!(names, vec!["OrgVo", "RoUserVo", "UserVo"], "只取闭包");
        assert!(!schemas.contains_key("Unrelated"), "无关 schema 不进详情");
    }

    #[test]
    fn schema_闭包遇环不死循环() {
        let doc = serde_json::json!({
            "components": {
                "schemas": {
                    "Node": {
                        "type": "object",
                        "properties": {
                            "children": {
                                "type": "array",
                                "items": { "$ref": "#/components/schemas/Node" }
                            }
                        }
                    }
                }
            }
        });
        let operation = serde_json::json!({
            "requestBody": { "$ref": "#/components/schemas/Node" }
        });
        let schemas = collect_schemas(&doc, &operation);
        assert_eq!(schemas.len(), 1);
        assert!(schemas.contains_key("Node"));
    }

    #[test]
    fn schema_闭包有数量上限() {
        let mut schemas = serde_json::Map::new();
        for index in 0..(MAX_DETAIL_SCHEMAS + 20) {
            let name = format!("S{index}");
            let next = format!("S{}", index + 1);
            schemas.insert(
                name,
                serde_json::json!({ "properties": { "next": { "$ref": format!("#/components/schemas/{next}") } } }),
            );
        }
        let doc = serde_json::json!({ "components": { "schemas": schemas } });
        let operation = serde_json::json!({ "$ref": "#/components/schemas/S0" });
        let collected = collect_schemas(&doc, &operation);
        assert_eq!(collected.len(), MAX_DETAIL_SCHEMAS, "按上限截断");
    }

    #[test]
    fn 字段闭包收齐请求与响应且自引用不死循环() {
        let doc = serde_json::json!({
            "components": {
                "schemas": {
                    "Node": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "integer" },
                            "children": {
                                "type": "array",
                                "items": { "$ref": "#/components/schemas/Node" }
                            }
                        }
                    },
                    "SaveDto": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string" },
                            "alertLevel": { "type": "string" },
                            "node": { "$ref": "#/components/schemas/Node" }
                        }
                    }
                }
            },
            "paths": {
                "/x/save": {
                    "post": {
                        "requestBody": {
                            "content": {
                                "application/json": {
                                    "schema": { "$ref": "#/components/schemas/SaveDto" }
                                }
                            }
                        },
                        "responses": {
                            "200": {
                                "description": "ok",
                                "content": {
                                    "application/json": {
                                        "schema": {
                                            "type": "object",
                                            "properties": { "code": { "type": "integer" } }
                                        }
                                    }
                                }
                            }
                        },
                        "x-robotech": { "shape": "/x/save", "module": "x", "source": "typed" }
                    }
                }
            }
        });
        let rows = rows_of(&doc, "x");
        let fields = &rows[0].fields;
        for expected in ["name", "alertlevel", "node", "id", "children", "code"] {
            assert!(
                fields.iter().any(|field| field == expected),
                "缺字段 {expected}: {fields:?}"
            );
        }
        // 自引用只收敛一次，不会把同一批名字无限放大
        assert!(fields.len() < 20, "{fields:?}");
    }

    #[test]
    fn 关键字能命中字段名与模块名() {
        let doc = serde_json::json!({
            "components": {
                "schemas": {
                    "SaveDto": {
                        "type": "object",
                        "properties": { "alertLevel": { "type": "string" } }
                    }
                }
            },
            "paths": {
                "/alarm/rule/save": {
                    "post": {
                        "requestBody": {
                            "content": {
                                "application/json": {
                                    "schema": { "$ref": "#/components/schemas/SaveDto" }
                                }
                            }
                        },
                        "x-robotech": { "shape": "/alarm/rule/save", "module": "rule", "source": "typed" }
                    }
                }
            }
        });
        let rows = rows_of(&doc, "alarm");
        // 字段名大小写混写也能命中：字段名入库时统一小写
        let kw = |text: &str| robotech::keyword::parse_keywords(text);
        assert!(matches_keyword(&rows[0], &kw("alertlevel")));
        assert!(matches_keyword(&rows[0], &kw("rule")));
        assert!(!matches_keyword(&rows[0], &kw("不存在的东西")));
        // 多关键字 AND：任一关键字不命中即不算命中
        assert!(matches_keyword(&rows[0], &kw("ALARM rule")));
        assert!(matches_keyword(&rows[0], &kw("rule alertlevel")));
        assert!(!matches_keyword(&rows[0], &kw("rule 不存在的东西")));
    }

    /// 缺 `x-robotech` 的契约必须被拒，而不是解析成「0 条路由」
    #[test]
    fn 契约缺结构版本时拒绝解析() {
        let doc = serde_json::json!({
            "info": { "title": "old", "version": "1.0.0" },
            "paths": { "/old/thing": { "get": { "operationId": "GET:/old/thing" } } }
        });
        let error = contract_identity(&doc).expect_err("旧契约不该通过");
        assert!(error.contains("x-robotech"), "{error}");
    }

    /// 版本号不同同样拒解析：宁可整服务标红，也不要悄悄读出 0 条
    #[test]
    fn 契约结构版本不一致时拒绝解析() {
        let doc = serde_json::json!({
            "x-robotech": { "service": "x", "contractVersion": 99 },
            "paths": {}
        });
        let error = contract_identity(&doc).expect_err("版本 99 不该通过");
        assert!(error.contains("99"), "{error}");
        let ok = serde_json::json!({
            "x-robotech": { "service": "x", "contractVersion": robotech::web::CONTRACT_SCHEMA_VERSION },
            "paths": {}
        });
        assert!(contract_identity(&ok).is_ok());
    }
}
