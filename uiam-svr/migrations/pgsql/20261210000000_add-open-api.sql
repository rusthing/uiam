-- 旧 gatex 开放 API 接入：组织授权、资源限流规则与路由协议选项。
-- 新库由 create-table-pgsql.sql 建表；本脚本只收敛已经初始化过的库。

alter table uiam_gateway add column if not exists open_api_json TEXT null;
comment on column uiam_gateway.open_api_json is
'开放API全局配置（JSON）
对应 gatex [open-api] 的 redis-url / max-body-bytes / upstream-timeout-ms；授权与规则在子表';

alter table uiam_gateway_route add column if not exists api_json TEXT null;
comment on column uiam_gateway_route.api_json is
'开放 API 协议（JSON）
有值即 access-policy=api；对应 dest-method / dest-uri / is-body / 旧脚本归档';

create table uiam_open_api_credential (
    id              INT8          not null,
    gateway_id      INT8          not null,
    org_id          INT8,
    code            VARCHAR(50)   not null,
    sign_user_id    VARCHAR(100)  not null,
    public_key      VARCHAR(500)  not null,
    private_key     VARCHAR(500),
    seq_no          INT4          not null default 0,
    enabled         BOOL          not null default true,
    remark          VARCHAR(200),
    creater_id      INT8          not null,
    create_ms       INT8          not null,
    updater_id      INT8          not null,
    update_ms       INT8          not null,
    constraint PK_UIAM_OPEN_API_CREDENTIAL primary key (id),
    constraint AK_CODE_UIAM_OPEN_API_CREDENTIAL unique (gateway_id, code)
);

comment on table uiam_open_api_credential is
'开放 API 授权
旧 org_auth：authCode、SM2 密钥与响应签名顺序';
comment on column uiam_open_api_credential.id is 'ID';
comment on column uiam_open_api_credential.gateway_id is '所属网关实例ID';
comment on column uiam_open_api_credential.org_id is '旧 ADM 组织 ID，仅作弱引用和迁移溯源，不建跨域外键';
comment on column uiam_open_api_credential.code is '旧 authCode，实例内唯一
@len 1..=50';
comment on column uiam_open_api_credential.sign_user_id is '旧 userId
@len 1..=100';
comment on column uiam_open_api_credential.public_key is 'Hex/Base64/Hex+Base64 编码的 SM2 SEC1 公钥
@len 1..=500';
comment on column uiam_open_api_credential.private_key is '仅本网关作为响应方时使用；任何查询接口不回显
@len 0..=500';
comment on column uiam_open_api_credential.seq_no is '响应签名身份取 seq_no 最小的启用授权';
comment on column uiam_open_api_credential.enabled is '启用';
comment on column uiam_open_api_credential.remark is '备注
@len 0..=200';

create table uiam_open_api_rule (
    id              INT8          not null,
    gateway_id      INT8          not null,
    credential_id   INT8,
    resource_code   VARCHAR(500)  not null,
    scope           VARCHAR(20)   not null,
    method          VARCHAR(10),
    path            VARCHAR(300),
    quantity        INT4          not null,
    time_cycle      INT4          not null,
    enabled         BOOL          not null default true,
    remark          VARCHAR(200),
    creater_id      INT8          not null,
    create_ms       INT8          not null,
    updater_id      INT8          not null,
    update_ms       INT8          not null,
    constraint PK_UIAM_OPEN_API_RULE primary key (id)
);

comment on table uiam_open_api_rule is
'开放 API 限流规则
旧 gateway_flow_rule + gateway_resource；resource_code 保留旧匹配口径';
comment on column uiam_open_api_rule.id is 'ID';
comment on column uiam_open_api_rule.gateway_id is '所属网关实例ID';
comment on column uiam_open_api_rule.credential_id is '关联授权；resource_code 保留旧资源编码';
comment on column uiam_open_api_rule.resource_code is '旧 gateway_resource.code：authCode 或 METHOD:srcUri:authCode
@len 1..=500';
comment on column uiam_open_api_rule.scope is 'credential / route_credential / global
@len 1..=20';
comment on column uiam_open_api_rule.method is 'route_credential 时的源方法
@len 0..=10';
comment on column uiam_open_api_rule.path is 'route_credential 时的源 URI 前缀
@len 0..=300';
comment on column uiam_open_api_rule.quantity is '一个时间窗口内允许的请求数';
comment on column uiam_open_api_rule.time_cycle is '窗口长度（秒）';
comment on column uiam_open_api_rule.enabled is '启用';
comment on column uiam_open_api_rule.remark is '备注
@len 0..=200';

create index idx_uiam_open_api_credential_gateway
    on uiam_open_api_credential using btree (gateway_id);
create index idx_uiam_open_api_rule_gateway
    on uiam_open_api_rule using btree (gateway_id);
create index idx_uiam_open_api_rule_credential
    on uiam_open_api_rule using btree (credential_id);

-- 外键统一 Restrict；使用 DO 块保证迁移重复执行时不会因约束已存在而失败。
do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'fk_gateway_id__from__uiam_gateway__open_api_credential') then
        alter table uiam_open_api_credential
            add constraint fk_gateway_id__from__uiam_gateway__open_api_credential
            foreign key (gateway_id) references uiam_gateway(id)
            on delete restrict on update restrict;
    end if;
    if not exists (select 1 from pg_constraint where conname = 'fk_gateway_id__from__uiam_gateway__open_api_rule') then
        alter table uiam_open_api_rule
            add constraint fk_gateway_id__from__uiam_gateway__open_api_rule
            foreign key (gateway_id) references uiam_gateway(id)
            on delete restrict on update restrict;
    end if;
    if not exists (select 1 from pg_constraint where conname = 'fk_credential_id__from__uiam_open_api_credential__rule') then
        alter table uiam_open_api_rule
            add constraint fk_credential_id__from__uiam_open_api_credential__rule
            foreign key (credential_id) references uiam_open_api_credential(id)
            on delete restrict on update restrict;
    end if;
end $$;
