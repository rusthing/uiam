-- 网关实例级认证配置结构化：原先只能手写进 extra_toml 的 [auth] 段，
-- 现在有独立列，管理面可以图形化配置并在发布前校验「要认证却没公钥」。
-- 值为 null 时渲染器不写 [auth]，老实例 extra_toml 里的 [auth] 继续生效；
-- 用管理面导入一份 TOML 后，[auth] 会搬到本列并从 extra_toml 里摘掉。
alter table uiam_gateway add column if not exists auth_json TEXT null;

comment on column uiam_gateway.auth_json is
'实例级认证配置（JSON）
对应 gatex [auth]：require_by_default / public_key / aud / redis_url /
session_idle_secs / session_key_prefix / redis_failure / skip_auth_exacts /
skip_auth_prefixes / token_cookie_name / allow_query_token；null = 不写 [auth] 段，沿用 extra_toml';
