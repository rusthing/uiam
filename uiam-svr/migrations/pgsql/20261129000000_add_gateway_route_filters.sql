-- 路由表增加响应过滤器列（兼容已初始化的库）
alter table uiam_gateway_route add column if not exists filters_json TEXT null;

comment on column uiam_gateway_route.filters_json is
'响应过滤器（JSON）
对应 ResponseFilterConfig，含 redirect/htmlBase/htmlReplace/loginSign，为空时用默认';
