-- 开放 API 路由独立成表（对齐旧 ADM_API_ROUTE），以及 gatex 经 NATS 上报的调用日志。
-- 新库由 create-table-pgsql.sql 建表；本脚本只收敛已经初始化过的库。

create table uiam_open_api_route (
    id              INT8          not null,
    gateway_id      INT8          not null,
    listener_id     INT8          not null,
    sort_order      INT4          not null default 0,
    name            VARCHAR(50)   not null,
    src_method      VARCHAR(10)   not null,
    src_uri         VARCHAR(300)  not null,
    dest_addr       VARCHAR(100)  not null,
    dest_method     VARCHAR(10)   not null,
    dest_uri        VARCHAR(300)  not null,
    is_body         BOOL          not null default true,
    enabled         BOOL          not null default true,
    remark          VARCHAR(200),
    creater_id      INT8          not null,
    create_ms       INT8          not null,
    updater_id      INT8          not null,
    update_ms       INT8          not null,
    constraint PK_UIAM_OPEN_API_ROUTE primary key (id),
    constraint AK_UIAM_OPEN_API_ROUTE_SRC unique (listener_id, src_method, src_uri)
);

comment on table uiam_open_api_route is
'开放 API 路由
旧 ADM_API_ROUTE：独立维护，渲染时合成 gatex access-policy=api 路由';
comment on column uiam_open_api_route.id is 'ID';
comment on column uiam_open_api_route.gateway_id is '所属网关实例ID';
comment on column uiam_open_api_route.listener_id is '所属监听器ID；监听器删除时级联删除';
comment on column uiam_open_api_route.sort_order is '同监听器内的展示顺序；渲染时排在普通路由之后';
comment on column uiam_open_api_route.name is '名称
@len 1..=50';
comment on column uiam_open_api_route.src_method is '调用方请求方法，如 POST
@len 1..=10';
comment on column uiam_open_api_route.src_uri is '调用方请求的精确路径，以 / 开头
@len 1..=300';
comment on column uiam_open_api_route.dest_addr is '上游主机，支持 host:port
@len 1..=100';
comment on column uiam_open_api_route.dest_method is '转发到上游时使用的方法
@len 1..=10';
comment on column uiam_open_api_route.dest_uri is '上游精确路径，可带固定 query
@len 1..=300';
comment on column uiam_open_api_route.is_body is 'true：业务 JSON 放 body；false：一级字段逐项放 query';
comment on column uiam_open_api_route.enabled is '启用';
comment on column uiam_open_api_route.remark is '备注
@len 0..=200';
comment on column uiam_open_api_route.creater_id is '创建者ID';
comment on column uiam_open_api_route.create_ms is '创建时间戳';
comment on column uiam_open_api_route.updater_id is '更新者ID';
comment on column uiam_open_api_route.update_ms is '更新时间戳';

create table uiam_open_api_call_log (
    id              INT8          not null,
    gateway_code    VARCHAR(100)  not null,
    auth_code       VARCHAR(50),
    method          VARCHAR(10)   not null,
    src_uri         VARCHAR(300)  not null,
    dest_uri        VARCHAR(300),
    result          INT4          not null,
    success         BOOL          not null,
    http_status     INT4,
    cost_ms         INT4          not null,
    request_id      VARCHAR(100),
    msg             VARCHAR(500),
    create_ms       INT8          not null,
    constraint PK_UIAM_OPEN_API_CALL_LOG primary key (id)
);

comment on table uiam_open_api_call_log is
'开放 API 调用日志
gatex 经 NATS 上报，按网关配置标识弱关联，不建外键';
comment on column uiam_open_api_call_log.id is 'ID';
comment on column uiam_open_api_call_log.gateway_code is '网关配置 data_id 去掉扩展名，如 gatex-rs-svr
@len 1..=100';
comment on column uiam_open_api_call_log.auth_code is '请求携带的 authCode；参数缺失时为空
@len 0..=50';
comment on column uiam_open_api_call_log.method is '调用方请求方法
@len 1..=10';
comment on column uiam_open_api_call_log.src_uri is '调用方请求路径（不含 query）
@len 1..=300';
comment on column uiam_open_api_call_log.dest_uri is '实际转发的上游路径；未进入转发时为空
@len 0..=300';
comment on column uiam_open_api_call_log.result is '旧协议 Vro.result';
comment on column uiam_open_api_call_log.success is '返回码等于成功码且 HTTP 状态为 2xx';
comment on column uiam_open_api_call_log.http_status is '返回给调用方的 HTTP 状态码；未写出响应时为空';
comment on column uiam_open_api_call_log.cost_ms is '从进入开放 API 到写出响应的耗时';
comment on column uiam_open_api_call_log.request_id is '与网关日志对齐的 X-Request-Id
@len 0..=100';
comment on column uiam_open_api_call_log.msg is '失败原因或成功提示
@len 0..=500';
comment on column uiam_open_api_call_log.create_ms is '创建时间戳';

create index idx_uiam_open_api_route_gateway
    on uiam_open_api_route using btree (gateway_id);

create index idx_uiam_open_api_call_log_gateway_create
    on uiam_open_api_call_log using btree (gateway_code, create_ms desc);

create index idx_uiam_open_api_call_log_gateway_auth
    on uiam_open_api_call_log using btree (gateway_code, auth_code);

-- 外键统一用 DO 块，重复执行不会因约束已存在而失败。
do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'fk_gateway_id__from__uiam_gateway__open_api_route') then
        alter table uiam_open_api_route
            add constraint fk_gateway_id__from__uiam_gateway__open_api_route
            foreign key (gateway_id) references uiam_gateway(id)
            on delete restrict on update restrict;
    end if;
    if not exists (select 1 from pg_constraint where conname = 'fk_listener_id__from__uiam_gateway_listener__open_api_route') then
        alter table uiam_open_api_route
            add constraint fk_listener_id__from__uiam_gateway_listener__open_api_route
            foreign key (listener_id) references uiam_gateway_listener(id)
            on delete cascade on update restrict;
    end if;
end $$;
