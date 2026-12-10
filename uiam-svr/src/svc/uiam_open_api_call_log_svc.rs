use robotech::db::get_db_conn;
use robotech::svc::SvcError;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, EntityTrait, PaginatorTrait, QueryFilter, QueryOrder,
    QuerySelect, Set,
};
use uiam_api::dto::UiamOpenApiCallLogQuery;
use uiam_api::vo::{OpenApiCallLogReport, UiamOpenApiCallLogPageVo, UiamOpenApiCallLogVo};

use crate::mo::uiam_open_api_call_log::{ActiveModel, Column, Entity};

/// 单字段最大字符数（与建表注释一致），超长截断而不是让入库失败。
fn truncate(value: Option<String>, max: usize) -> Option<String> {
    value.map(|text| {
        if text.chars().count() <= max {
            text
        } else {
            text.chars().take(max).collect()
        }
    })
}

fn required_truncate(value: String, max: usize) -> String {
    truncate(Some(value), max).unwrap_or_default()
}

/// # 调用日志分页
///
/// 按 `gateway_code` 精确过滤，其余条件可选；时间倒序。
pub async fn page_call_log(
    query: UiamOpenApiCallLogQuery,
) -> Result<UiamOpenApiCallLogPageVo, SvcError> {
    let db = get_db_conn()?;
    let page = query.page.unwrap_or(1).max(1);
    let page_size = query.page_size.unwrap_or(50).clamp(1, 200);

    let mut find = Entity::find().filter(Column::GatewayCode.eq(query.gateway_code.trim()));
    if let Some(auth_code) = query
        .auth_code
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        find = find.filter(Column::AuthCode.eq(auth_code));
    }
    if let Some(method) = query
        .method
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        find = find.filter(Column::Method.eq(method.to_ascii_uppercase()));
    }
    if let Some(success) = query.success {
        find = find.filter(Column::Success.eq(success));
    }
    if let Some(from_ms) = query.from_ms {
        find = find.filter(Column::CreateMs.gte(from_ms as i64));
    }
    if let Some(to_ms) = query.to_ms {
        find = find.filter(Column::CreateMs.lte(to_ms as i64));
    }

    let total = find
        .clone()
        .count(db.as_ref())
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("统计调用日志失败: {e}")))?;
    let rows = find
        .order_by_desc(Column::CreateMs)
        .order_by_desc(Column::Id)
        .offset((page - 1) as u64 * page_size as u64)
        .limit(page_size as u64)
        .all(db.as_ref())
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("查询调用日志失败: {e}")))?;

    Ok(UiamOpenApiCallLogPageVo {
        total,
        page,
        page_size,
        rows: rows.into_iter().map(UiamOpenApiCallLogVo::from).collect(),
    })
}

/// # 写入一条调用日志
///
/// NATS 消费端调用。字段超长时截断，避免一条脏数据让消费循环持续报错。
pub async fn insert_call_log(report: OpenApiCallLogReport) -> Result<(), SvcError> {
    let db = get_db_conn()?;
    let model = ActiveModel {
        id: Set(idworker::next_id()? as i64),
        gateway_code: Set(required_truncate(report.gateway_code, 100)),
        auth_code: Set(truncate(report.auth_code, 50)),
        method: Set(required_truncate(report.method, 10)),
        src_uri: Set(required_truncate(report.src_uri, 300)),
        dest_uri: Set(truncate(report.dest_uri, 300)),
        result: Set(report.result),
        success: Set(report.success),
        http_status: Set(report.http_status),
        cost_ms: Set(report.cost_ms.max(0)),
        request_id: Set(truncate(report.request_id, 100)),
        msg: Set(truncate(report.msg, 500)),
        create_ms: Set(report.create_ms),
    };
    model
        .insert(db.as_ref())
        .await
        .map_err(|e| SvcError::Runtime(anyhow::anyhow!("写入调用日志失败: {e}")))?;
    Ok(())
}
