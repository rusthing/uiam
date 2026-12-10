//! # 网关实体排序（框架能力接入）
//!
//! 路由的 `sort_no` 是匹配优先级：同一监听器下小的先匹配，命中即停。
//! 排序值由服务端维护，不信任客户端提交值：
//!
//! - 新增：`next_sort_order` 按 `listener_id` 取 `max+1`；
//! - 修改：`#[sortable]` 忽略客户端排序值；监听器变化时新组追加末尾、旧组紧凑；
//! - 删除 / 批量删除：同组后续前移，不留空洞；
//! - 重排：前端只提交「同组完整 id 顺序」，服务端按序写回 `1..n`。
//!
//! `FlatSort` 默认列名是 `sort_order`，这里用 struct update 改成库里的 `sort_no`。
//! 该常量是「排序元信息」的唯一事实来源：实体 `#[sortable]` 与重排接口共用。

use robotech::dao::sort::{
    reorder_flat as framework_reorder_flat, FlatSort,
};
use robotech::dao::{begin_transaction, commit_transaction};
use robotech::db::get_db_conn;
use robotech::svc::SvcError;

/// 网关路由：按监听器分组，排序列为 `sort_no`。
pub const SORT_GATEWAY_ROUTE: FlatSort = FlatSort {
    sort_col: "sort_no",
    ..FlatSort::new("uiam_gateway_route").with_group("listener_id")
};

/// 开放 API 路由：按监听器分组，排序列为 `sort_order`。
pub const SORT_OPEN_API_ROUTE: FlatSort = FlatSort {
    sort_col: "sort_order",
    ..FlatSort::new("uiam_open_api_route").with_group("listener_id")
};

/// # 路由重排
///
/// 提交的 id 必须恰好覆盖同一监听器的全部路由，事务内按提交顺序写回 `1..n`。
pub async fn reorder_gateway_route(
    ids: Vec<u64>,
    operator_id: u64,
) -> Result<u64, SvcError> {
    let db = get_db_conn()?;
    let tx = begin_transaction(db.as_ref()).await?;
    let affected = framework_reorder_flat(&tx, &SORT_GATEWAY_ROUTE, &ids, Some(operator_id)).await?;
    commit_transaction(tx).await?;
    Ok(affected)
}

/// # 开放 API 路由重排
///
/// 提交的 id 必须恰好覆盖同一监听器的全部开放 API 路由，事务内按提交顺序
/// 写回 `1..n`。
pub async fn reorder_open_api_route(
    ids: Vec<u64>,
    operator_id: u64,
) -> Result<u64, SvcError> {
    let db = get_db_conn()?;
    let tx = begin_transaction(db.as_ref()).await?;
    let affected = framework_reorder_flat(&tx, &SORT_OPEN_API_ROUTE, &ids, Some(operator_id)).await?;
    commit_transaction(tx).await?;
    Ok(affected)
}
