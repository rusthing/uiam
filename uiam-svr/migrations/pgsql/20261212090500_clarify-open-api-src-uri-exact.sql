-- 20261210100000 已在生产执行后，其字段注释曾被直接改写，导致 sqlx 校验和变化。
-- 历史迁移必须保持原样；这里用新迁移表达“src_uri 为精确路径”的注释修正。
comment on column uiam_open_api_route.src_uri is '调用方请求的精确路径，以 / 开头
@len 1..=300';
