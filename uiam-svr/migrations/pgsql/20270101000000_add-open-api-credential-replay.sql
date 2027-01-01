-- 开放 API 授权增加重放防护开关与窗口，按 authCode 粒度灰度。
--
-- 两列都有默认值：老数据补成「关闭 + 窗口 0」，渲染结果与改动前完全一致
-- （gatex 侧这两个键本来就是默认 false / 0，等价于不校验）。
-- replay_protect 打开且 replay_window_ms 大于 0 时才真正校验 requestTime，
-- 0 表示只开开关、先不收紧窗口。
alter table uiam_open_api_credential
    add column if not exists replay_protect BOOL not null default false;

alter table uiam_open_api_credential
    add column if not exists replay_window_ms INT4 not null default 0;

comment on column uiam_open_api_credential.replay_protect is
'开启后校验请求时间戳与重放窗口；默认关闭，与旧行为一致';

comment on column uiam_open_api_credential.replay_window_ms is
'允许的请求时间偏差（毫秒）；0 表示不校验';
