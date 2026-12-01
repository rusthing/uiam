-- 路由表增加超时与限流列（兼容已初始化的库）
--
-- gatex 2.0.16 起单条路由可以覆盖上游超时、配置令牌桶限流。管理面必须能把这两项
-- 存下来并渲染出去，否则「在 KV 里手写过 timeout/limit」的配置经管理面发布一次
-- 就会被静默抹掉——渲染只输出库里有列的东西。
alter table uiam_gateway_route add column if not exists timeout_json TEXT null;
alter table uiam_gateway_route add column if not exists limit_json TEXT null;

comment on column uiam_gateway_route.timeout_json is
'上游超时覆盖（JSON）
对应 RouteTimeoutConfig：connect / total-connect / read / write / idle，为空表示全部用全局默认值';

comment on column uiam_gateway_route.limit_json is
'限流（JSON）
对应 RouteLimitConfig：qps / burst / per-user，为空表示不限流（每副本令牌桶，非全局限额）';
