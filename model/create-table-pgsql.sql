/*==============================================================*/
/* DBMS name:      PostgreSQL 9.x                               */
/* Created on:     2026/12/02 11:15:00                          */
/*                                                              */
/* uiam 数据模型基线（由 model/uiam-pgsql.pdm 生成）              */
/* 表结构改动必须先改 PowerDesigner 模型，再生成此文件与迁移。     */
/*==============================================================*/


/*==============================================================*/
/* Table: uiam_gateway                                       */
/*==============================================================*/
create table uiam_gateway (
   id                   INT8                 not null,
   code                 VARCHAR(50)          not null,
   name                 VARCHAR(50)          not null,
   consul_key           VARCHAR(200)         not null,
   extra_toml           TEXT,
   ops_json             TEXT,
   static_json          TEXT,
   upstream_error_json  TEXT,
   remark               VARCHAR(200),
   enabled              BOOL                 not null default true,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   auth_json            TEXT,
   open_api_json        TEXT,
   constraint PK_UIAM_GATEWAY primary key (id),
   constraint AK_CODE_UIAM_GATEWAY unique (code),
   constraint AK_CONSUL_KEY_UIAM_GATEWAY unique (consul_key)
);

comment on table uiam_gateway is
'网关实例
一个实例对应 Consul KV 里的一个 key，也对应一组 pingora 进程';

comment on column uiam_gateway.id is
'ID';

comment on column uiam_gateway.code is
'实例标识
与 Consul 注册名一致
@len 1..=50';

comment on column uiam_gateway.name is
'展示名
@len 1..=50';

comment on column uiam_gateway.consul_key is
'Consul KV 的完整 key
发布时整份 TOML 就 PUT 到这里
@len 1..=200';

comment on column uiam_gateway.extra_toml is
'高级配置（TOML 文本）
对应 AppConfig.pingora-conf 等无法结构化的部分，留空表示全用默认值';

comment on column uiam_gateway.ops_json is
'运维端点配置（JSON）
对应 OpsConfig：health_path / metrics_path / addrs';

comment on column uiam_gateway.static_json is
'静态资源配置（JSON）
对应 StaticConfig：root_dir / page_404_path';

comment on column uiam_gateway.upstream_error_json is
'上游异常配置（JSON）
对应 UpstreamErrorConfig';

comment on column uiam_gateway.remark is
'备注
@len 0..=200';

comment on column uiam_gateway.enabled is
'启用
停用的实例不参与发布';

comment on column uiam_gateway.creater_id is
'创建者ID';

comment on column uiam_gateway.create_ms is
'创建时间戳';

comment on column uiam_gateway.updater_id is
'更新者ID';

comment on column uiam_gateway.update_ms is
'更新时间戳';

comment on column uiam_gateway.auth_json is
'实例级认证配置（JSON）
对应 gatex [auth]：require_by_default / public_key / aud / redis_url /
session_idle_secs / session_key_prefix / redis_failure / skip_auth_exacts /
skip_auth_prefixes / token_cookie_name / allow_query_token；null = 不写 [auth] 段，沿用 extra_toml';

comment on column uiam_gateway.open_api_json is
'开放API全局配置（JSON）
对应 gatex [open-api] 的 redis-url / max-body-bytes / upstream-timeout-ms；授权与规则在子表';


/*==============================================================*/
/* Table: uiam_gateway_listener                              */
/*==============================================================*/
create table uiam_gateway_listener (
   id                   INT8                 not null,
   gateway_id           INT8                 not null,
   kind                 INT2                 not null,
   sort_no              INT4                 not null default 0,
   addrs_json           TEXT                 not null,
   remark               VARCHAR(200),
   enabled              BOOL                 not null default true,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   constraint PK_UIAM_GATEWAY_LISTENER primary key (id)
);

comment on table uiam_gateway_listener is
'监听器
HTTP 与 TCP 的 listener 结构同构（都是 addrs + routes），用 kind 区分，不建两张表';

comment on column uiam_gateway_listener.id is
'ID';

comment on column uiam_gateway_listener.gateway_id is
'所属网关实例ID';

comment on column uiam_gateway_listener.kind is
'监听器类型
@enum ListenerKind default=Http
  1=Http  HTTP / HTTPS 监听器，渲染到 `listeners`
  2=Tcp   TCP 监听器，渲染到 `tcp-listeners`';

comment on column uiam_gateway_listener.sort_no is
'渲染顺序
listeners 是数组，顺序即语义';

comment on column uiam_gateway_listener.addrs_json is
'监听地址（JSON）
Vec<ListenerAddrConfig>，含 addr 与可选 tls';

comment on column uiam_gateway_listener.remark is
'备注
@len 0..=200';

comment on column uiam_gateway_listener.enabled is
'启用
停用的不参与渲染';

comment on column uiam_gateway_listener.creater_id is
'创建者ID';

comment on column uiam_gateway_listener.create_ms is
'创建时间戳';

comment on column uiam_gateway_listener.updater_id is
'更新者ID';

comment on column uiam_gateway_listener.update_ms is
'更新时间戳';


/*==============================================================*/
/* Table: uiam_gateway_route                                 */
/*==============================================================*/
create table uiam_gateway_route (
   id                   INT8                 not null,
   listener_id          INT8                 not null,
   sort_no              INT4                 not null default 0,
   name                 VARCHAR(100)         not null,
   matcher_json         TEXT                 not null,
   to_json              TEXT                 not null,
   log_json             TEXT,
   filters_json         TEXT,
   enabled              BOOL                 not null default true,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   auth                 BOOL,
   timeout_json         TEXT,
   limit_json           TEXT,
   api_json             TEXT,
   identity_mode        VARCHAR(16)         null,
   app_code             VARCHAR(50)         null,
   constraint PK_UIAM_GATEWAY_ROUTE primary key (id)
);

comment on table uiam_gateway_route is
'路由
顺序即语义，前面的先匹配';

comment on column uiam_gateway_route.id is
'ID';

comment on column uiam_gateway_route.listener_id is
'所属监听器ID';

comment on column uiam_gateway_route.sort_no is
'匹配顺序
顺序即语义，前面的先匹配
@range 0..=9999';

comment on column uiam_gateway_route.name is
'名称
便于人看的名字，如「adm 后台接口」
@len 1..=100';

comment on column uiam_gateway_route.matcher_json is
'匹配条件（JSON）
对应 RouteMatcherConfig，有 5 种变体';

comment on column uiam_gateway_route.to_json is
'转发目标（JSON）
对应 ToConfig';

comment on column uiam_gateway_route.log_json is
'日志配置（JSON）
对应 LogConfig，为空时用默认';

comment on column uiam_gateway_route.filters_json is
'响应过滤器（JSON）
对应 ResponseFilterConfig，含 redirect/htmlBase/htmlReplace/loginSign，为空时用默认';

comment on column uiam_gateway_route.enabled is
'启用';

comment on column uiam_gateway_route.creater_id is
'创建者ID';

comment on column uiam_gateway_route.create_ms is
'创建时间戳';

comment on column uiam_gateway_route.updater_id is
'更新者ID';

comment on column uiam_gateway_route.update_ms is
'更新时间戳';

comment on column uiam_gateway_route.auth is
'是否要求认证（NULL = 随实例默认）
NULL：继承实例 [auth] require-by-default（默认不认证）
true：这条路由要认证，验签通过才转发并注入 X-User-Id
false：这条路由显式不认证，即实例默认要求认证时也放行';

comment on column uiam_gateway_route.timeout_json is
'上游超时覆盖（JSON）
对应 RouteTimeoutConfig：connect / total-connect / read / write / idle，为空表示全部用全局默认值';

comment on column uiam_gateway_route.limit_json is
'限流（JSON）
对应 RouteLimitConfig：qps / burst / per-user，为空表示不限流（每副本令牌桶，非全局限额）';

comment on column uiam_gateway_route.api_json is
'开放 API 协议（JSON）
有值即 access-policy=api；对应 dest-method / dest-uri / is-body / 旧脚本归档';


/*==============================================================*/
/* Table: uiam_gateway_balancer                              */
/*==============================================================*/
create table uiam_gateway_balancer (
   id                   INT8                 not null,
   gateway_id           INT8                 not null,
   name                 VARCHAR(100)         not null,
   config_json          TEXT                 not null,
   remark               VARCHAR(200),
   enabled              BOOL                 not null default true,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   constraint PK_UIAM_GATEWAY_BALANCER primary key (id),
   constraint AK_NAME_UIAM_GATEWAY_BALANCER unique (gateway_id, name)
);

comment on table uiam_gateway_balancer is
'负载均衡器
balancers 是实例级全局 map，不分 listener';

comment on column uiam_gateway_balancer.id is
'ID';

comment on column uiam_gateway_balancer.gateway_id is
'所属网关实例ID';

comment on column uiam_gateway_balancer.name is
'名称
被 to.type = load-balancer 引用的名字，必须独立成列以便发布前做引用校验
@len 1..=100';

comment on column uiam_gateway_balancer.config_json is
'配置（JSON）
对应 BalancerConfig：算法、后端列表、健康检查';

comment on column uiam_gateway_balancer.remark is
'备注
@len 0..=200';

comment on column uiam_gateway_balancer.enabled is
'启用';

comment on column uiam_gateway_balancer.creater_id is
'创建者ID';

comment on column uiam_gateway_balancer.create_ms is
'创建时间戳';

comment on column uiam_gateway_balancer.updater_id is
'更新者ID';

comment on column uiam_gateway_balancer.update_ms is
'更新时间戳';


/*==============================================================*/
/* Table: uiam_gateway_release                               */
/*==============================================================*/
create table uiam_gateway_release (
   id                   INT8                 not null,
   gateway_id           INT8                 not null,
   version              INT4                 not null,
   content              TEXT                 not null,
   checksum             VARCHAR(64)          not null,
   pushed               BOOL                 not null default false,
   pushed_ms            INT8,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   remark               VARCHAR(200),
   constraint PK_UIAM_GATEWAY_RELEASE primary key (id),
   constraint AK_VERSION_UIAM_GATEWAY_RELEASE unique (gateway_id, version)
);

comment on table uiam_gateway_release is
'发布版本
content 是唯一存渲染结果的地方；回滚 = 把历史 content 重新 PUT，不重新渲染';

comment on column uiam_gateway_release.id is
'ID';

comment on column uiam_gateway_release.gateway_id is
'所属网关实例ID';

comment on column uiam_gateway_release.version is
'版本号
同一实例内从 1 递增';

comment on column uiam_gateway_release.content is
'渲染出的完整 TOML';

comment on column uiam_gateway_release.checksum is
'内容摘要
sha256 hex，用于「内容没变就不重复推」
@len 64..=64';

comment on column uiam_gateway_release.pushed is
'是否已推到 Consul
发布 != 生效：这里只代表 KV 写成功';

comment on column uiam_gateway_release.pushed_ms is
'推送成功时间戳';

comment on column uiam_gateway_release.creater_id is
'发布者ID';

comment on column uiam_gateway_release.create_ms is
'发布时间戳';

comment on column uiam_gateway_release.updater_id is
'最后操作者ID
只有推送回填（pushed / pushed_ms）会改这张表，所以这里是「谁触发的那次推送」';

comment on column uiam_gateway_release.update_ms is
'最后操作时间戳
同上：推送成功回填时刷新，用于判断「这条记录是不是刚被推过」';

comment on column uiam_gateway_release.remark is
'发布备注
发布时填写的一句话说明；回滚记录自动写「回滚自 vX」
@len 0..=200';


/*==============================================================*/
/* Table: uiam_user_pref                                     */
/*==============================================================*/
create table uiam_user_pref (
   id                   INT8                 not null,
   user_id              INT8                 not null,
   pref_key             VARCHAR(64)          not null,
   pref_value           TEXT                 not null,
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
   constraint PK_UIAM_USER_PREF primary key (id),
   constraint AK_USER_KEY_UIAM_USER_PREF unique (user_id, pref_key)
);

comment on table uiam_user_pref is
'用户偏好
按用户保存桌面布局等前端偏好，key 由前端约定，value 为 JSON 文本
一个用户可以有多个 key，同一 key 只有一行';

comment on column uiam_user_pref.id is
'ID';

comment on column uiam_user_pref.user_id is
'用户 ID
来自 X-User-Id，与 adm 的用户主键一致';

comment on column uiam_user_pref.pref_key is
'偏好键
如 uiam-desktop / uiam-widget-appearance / uiam-site / uiam-gallery
@len 1..=64';

comment on column uiam_user_pref.pref_value is
'偏好值
JSON 文本，结构由对应模块自行解释
@len 1..';

comment on column uiam_user_pref.creater_id is
'创建人 ID';

comment on column uiam_user_pref.create_ms is
'创建时间戳（毫秒）';

comment on column uiam_user_pref.updater_id is
'最后修改人 ID';

comment on column uiam_user_pref.update_ms is
'最后修改时间戳（毫秒）';


/*==============================================================*/
/* Table: uiam_open_api_credential                              */
/*==============================================================*/
create table uiam_open_api_credential (
   id                   INT8                 not null,
   gateway_id           INT8                 not null,
   org_id               INT8,
   code                 VARCHAR(50)          not null,
   sign_user_id         VARCHAR(100)         not null,
   public_key           VARCHAR(500)         not null,
   private_key          VARCHAR(500),
   sort_order           INT4                 not null default 0,
   enabled              BOOL                 not null default true,
   replay_protect       BOOL                 not null default false,
   replay_window_ms     INT4                 not null default 0,
   remark               VARCHAR(200),
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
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
comment on column uiam_open_api_credential.sort_order is '响应签名身份取排序号最小的启用授权';
comment on column uiam_open_api_credential.enabled is '启用';
comment on column uiam_open_api_credential.replay_protect is '开启后校验请求时间戳与重放窗口；默认关闭，与旧行为一致';
comment on column uiam_open_api_credential.replay_window_ms is '允许的请求时间偏差（毫秒）；0 表示不校验';
comment on column uiam_open_api_credential.remark is '备注
@len 0..=200';
comment on column uiam_open_api_credential.creater_id is '创建者ID';
comment on column uiam_open_api_credential.create_ms is '创建时间戳';
comment on column uiam_open_api_credential.updater_id is '更新者ID';
comment on column uiam_open_api_credential.update_ms is '更新时间戳';

/*==============================================================*/
/* Table: uiam_open_api_rule                                    */
/*==============================================================*/
create table uiam_open_api_rule (
   id                   INT8                 not null,
   gateway_id           INT8                 not null,
   credential_id        INT8,
   resource_code        VARCHAR(500)         not null,
   scope                VARCHAR(20)          not null,
   method               VARCHAR(10),
   path                 VARCHAR(300),
   quantity             INT4                 not null,
   time_cycle           INT4                 not null,
   enabled              BOOL                 not null default true,
   remark               VARCHAR(200),
   creater_id           INT8                 not null,
   create_ms            INT8                 not null,
   updater_id           INT8                 not null,
   update_ms            INT8                 not null,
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
comment on column uiam_open_api_rule.creater_id is '创建者ID';
comment on column uiam_open_api_rule.create_ms is '创建时间戳';
comment on column uiam_open_api_rule.updater_id is '更新者ID';
comment on column uiam_open_api_rule.update_ms is '更新时间戳';


/*==============================================================*/
/* 外键约束                                                      */
/*==============================================================*/

alter table uiam_gateway_listener
    add constraint fk_gateway_id__from__uiam_gateway foreign key (gateway_id)
        references uiam_gateway (id)
        on delete restrict on update restrict;

alter table uiam_gateway_route
    add constraint fk_listener_id__from__uiam_gateway_listener foreign key (listener_id)
        references uiam_gateway_listener (id)
        on delete cascade on update restrict;

alter table uiam_gateway_balancer
    add constraint fk_gateway_id__from__uiam_gateway foreign key (gateway_id)
        references uiam_gateway (id)
        on delete restrict on update restrict;

alter table uiam_gateway_release
    add constraint fk_gateway_id__from__uiam_gateway foreign key (gateway_id)
        references uiam_gateway (id)
        on delete restrict on update restrict;

alter table uiam_open_api_credential
    add constraint fk_gateway_id__from__uiam_gateway__open_api_credential foreign key (gateway_id)
        references uiam_gateway (id)
        on delete restrict on update restrict;

alter table uiam_open_api_rule
    add constraint fk_gateway_id__from__uiam_gateway__open_api_rule foreign key (gateway_id)
        references uiam_gateway (id)
        on delete restrict on update restrict;

alter table uiam_open_api_rule
    add constraint fk_credential_id__from__uiam_open_api_credential__rule foreign key (credential_id)
        references uiam_open_api_credential (id)
        on delete restrict on update restrict;

/*==============================================================*/
/* 索引                                                          */
/*==============================================================*/

create index idx_uiam_gateway_listener_gateway
    on uiam_gateway_listener using btree (gateway_id, kind, sort_no);

create index idx_uiam_gateway_route_listener
    on uiam_gateway_route using btree (listener_id, sort_no);

create index idx_uiam_open_api_credential_gateway
    on uiam_open_api_credential using btree (gateway_id);

create index idx_uiam_open_api_rule_gateway
    on uiam_open_api_rule using btree (gateway_id);

create index idx_uiam_open_api_rule_credential
    on uiam_open_api_rule using btree (credential_id);

create index idx_uiam_gateway_balancer_gateway
    on uiam_gateway_balancer using btree (gateway_id);

create index idx_uiam_gateway_release_gateway_create
    on uiam_gateway_release using btree (gateway_id, create_ms desc);

create index idx_uiam_user_pref_user
    on uiam_user_pref using btree (user_id);

/*==============================================================*/
/* 表结构：桌面组件定义与布局                                    */
/*==============================================================*/

create table uiam_widget (
    id              INT8       not null,
    source          varchar(32)  not null,
    app_code        varchar(64)  null,
    widget_code     varchar(64)  not null,
    name            varchar(64)  not null,
    description     varchar(255) not null,
    category        varchar(32)  not null,
    render_type     varchar(16)  not null,
    render_target   varchar(512) null,
    default_size    varchar(8)   not null,
    sizes           varchar(64)  not null,
    perm_urn        varchar(128) null,
    sort_order      INT4      not null default 0,
    enabled         BOOL      not null default true,
    remark          varchar(255) null,
    creater_id      INT8       not null default 0,
    create_ms       INT8       not null default 0,
    updater_id      INT8       not null default 0,
    update_ms       INT8       not null default 0,
    constraint pk_uiam_widget primary key (id),
    constraint ak_source_code_uiam_widget unique (source, widget_code)
);

create table uiam_widget_layout (
    id          INT8       not null,
    role_id     INT8       not null default 0,
    role_name   varchar(128) null,
    name        varchar(64)  not null,
    items       text         not null,
    version     INT4      not null default 1,
    enabled     BOOL      not null default true,
    remark      varchar(255) null,
    creater_id  INT8       not null default 0,
    create_ms   INT8       not null default 0,
    updater_id  INT8       not null default 0,
    update_ms   INT8       not null default 0,
    constraint pk_uiam_widget_layout primary key (id),
    constraint ak_role_uiam_widget_layout unique (role_id)
);

create index idx_uiam_widget_source
    on uiam_widget using btree (source, enabled, sort_order);

create index idx_uiam_widget_layout_role
    on uiam_widget_layout using btree (role_id, enabled);

/*==============================================================*/
/* Table: uiam_option                                           */
/*==============================================================*/
create table uiam_option (
    id              INT8          not null,
    code            VARCHAR(50)   not null,
    name            VARCHAR(50)   not null,
    value           TEXT          not null,
    remark          VARCHAR(200)  null,
    creater_id      INT8          not null,
    create_ms       INT8          not null,
    updater_id      INT8          not null,
    update_ms       INT8          not null,
    constraint pk_uiam_option primary key (id),
    constraint ak_code_uiam_option unique (code)
);

comment on table uiam_option is
'全局选项
一个 code 一行，保存站点标题、站点图标等平台级配置；缺失时由业务代码回退默认值';

comment on column uiam_option.id is 'ID';
comment on column uiam_option.code is '选项编码，全局唯一，如 site_title / site_icon';
comment on column uiam_option.name is '选项名称，供管理与排查使用';
comment on column uiam_option.value is '选项值（文本），格式由对应业务模块解释';
comment on column uiam_option.remark is '备注
@len 0..=200';
comment on column uiam_option.creater_id is '创建人 ID';
comment on column uiam_option.create_ms is '创建时间戳（毫秒）';
comment on column uiam_option.updater_id is '最后修改人 ID';
comment on column uiam_option.update_ms is '最后修改时间戳（毫秒）';

/*==============================================================*/
/* Table: uiam_open_api_route                                   */
/*==============================================================*/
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

/*==============================================================*/
/* Table: uiam_open_api_call_log                                */
/*==============================================================*/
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

alter table uiam_open_api_route
    add constraint fk_gateway_id__from__uiam_gateway__open_api_route foreign key (gateway_id)
        references uiam_gateway (id)
        on delete restrict on update restrict;

alter table uiam_open_api_route
    add constraint fk_listener_id__from__uiam_gateway_listener__open_api_route foreign key (listener_id)
        references uiam_gateway_listener (id)
        on delete cascade on update restrict;
