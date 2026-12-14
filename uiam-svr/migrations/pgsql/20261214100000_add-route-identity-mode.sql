-- 路由增加身份模式（Java 旧应用透传 / Rust 新应用可选认证）
--
-- 为空表示沿用实例级 [auth] pass-identity-default，与改动前行为完全一致。
-- 取值只有三档，由渲染层校验（非法值在发布预览阶段就会报错，不会推到网关）：
--   inherit     不写配置，随实例默认
--   passthrough 显式保留客户端 X-User-Id（Java 旧应用，靠前端自报身份）
--   optional    先剥后认：认得出登录身份就注入真实身份，认不出用
--               [auth] public-default-user-id 兜底（Rust 新应用）
alter table uiam_gateway_route add column if not exists identity_mode VARCHAR(16) null;

comment on column uiam_gateway_route.identity_mode is
'身份模式
inherit/空 = 随实例 pass-identity-default；passthrough = 透传客户端 X-User-Id（Java 旧应用）；
optional = 可选认证，登录注入真实身份、未登录注入 public-default-user-id（Rust 新应用）';
