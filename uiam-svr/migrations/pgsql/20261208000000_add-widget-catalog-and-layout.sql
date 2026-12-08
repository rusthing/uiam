-- 桌面 widget 目录与默认/角色布局
--
-- 定义从前端代码搬到数据库，按来源隔离：source=uiam 为内置，其余为应用编码。
-- 布局 role_id=0 表示默认，非 0 为 adm 角色 ID（跨库引用，刻意不加外键）。
-- 用户自己摆过的桌面存在 uiam_user_pref[uiam-desktop]，优先级高于这两张表。

/*==============================================================*/
/* 表结构                                                        */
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

comment on table uiam_widget is '桌面 widget 定义，按来源隔离；uiam 为内置来源，其余为应用编码';
comment on column uiam_widget.source is '来源：uiam 内置或应用编码';
comment on column uiam_widget.app_code is '应用编码（adm_app.code）；source=uiam 时为空';
comment on column uiam_widget.widget_code is '来源内唯一编码，如 clock';
comment on column uiam_widget.render_type is 'builtin / iframe / data / placeholder';
comment on column uiam_widget.render_target is 'iframe 地址或 widget-data 端点键';
comment on column uiam_widget.sizes is '逗号分隔的允许尺寸';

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

comment on table uiam_widget_layout is '默认与角色级桌面布局；role_id=0 为默认';
comment on column uiam_widget_layout.role_id is '0 = 默认布局；非 0 = adm 角色 ID（无外键）';
comment on column uiam_widget_layout.items is 'JSON 数组：[{source,code,size,x,y}]';

/*==============================================================*/
/* 索引                                                          */
/*==============================================================*/

create index idx_uiam_widget_source
    on uiam_widget using btree (source, enabled, sort_order);

create index idx_uiam_widget_layout_role
    on uiam_widget_layout using btree (role_id, enabled);

/*==============================================================*/
/* 内置 widget 定义（source=uiam）                               */
/*==============================================================*/

insert into uiam_widget
    (id, source, app_code, widget_code, name, description, category,
     render_type, render_target, default_size, sizes, perm_urn, sort_order, enabled,
     remark, creater_id, create_ms, updater_id, update_ms)
values
    (1,  'uiam', null, 'clock',        '时钟',     '一格方卡里的表盘与秒针',       '生活', 'builtin', null, 'small',  'small,medium,large,xl', null, 10, true, null, 0, 0, 0, 0),
    (2,  'uiam', null, 'clock-digital','数字时钟', '一格方卡里的大号数字时间',     '生活', 'builtin', null, 'small',  'small,medium',          null, 11, true, null, 0, 0, 0, 0),
    (3,  'uiam', null, 'weather',      '天气',     '实时天气、逐小时与未来几天预报', '生活', 'builtin', null, 'medium', 'small,medium,large,xl', null, 20, true, null, 0, 0, 0, 0),
    (4,  'uiam', null, 'calendar',     '日历',     '今天的日期与农历',             '生活', 'builtin', null, 'small',  'small,medium,large,xl', null, 30, true, null, 0, 0, 0, 0),
    (5,  'uiam', null, 'count',        '网关实例', '查看网关实例总数',             '概览', 'builtin', null, 'small',  'small,medium',          null, 40, true, null, 0, 0, 0, 0),
    (6,  'uiam', null, 'enabled',      '启用中',   '掌握启用比例与停用数量',       '概览', 'builtin', null, 'small',  'small,medium',          null, 41, true, null, 0, 0, 0, 0),
    (7,  'uiam', null, 'apps',         '快捷应用', '一键打开常用管理应用',         '快捷', 'builtin', null, 'large',  'medium,large',          null, 50, true, null, 0, 0, 0, 0),
    (8,  'uiam', null, 'user',         '当前用户', '查看登录账号与会话状态',       '快捷', 'builtin', null, 'medium', 'small,medium,large',    null, 51, true, null, 0, 0, 0, 0),
    (9,  'uiam', null, 'nodes',        '实例状态', '扫一眼各实例的运行状态',       '概览', 'builtin', null, 'large',  'medium,large,xl',       null, 60, true, null, 0, 0, 0, 0),
    (10, 'uiam', null, 'releases',     '最近发布', '查看最近的发布与推送结果',     '发布', 'builtin', null, 'medium', 'medium,large,xl',      null, 70, true, null, 0, 0, 0, 0),
    (11, 'uiam', null, 'unpushed',     '未推送',   '查看还差多少次配置推送',       '发布', 'builtin', null, 'small',  'small,medium',          null, 71, true, null, 0, 0, 0, 0),
    (12, 'uiam', null, 'attention',    '待处理',   '处理从未发布或推送失败的实例', '发布', 'builtin', null, 'medium', 'medium,large,xl',      null, 72, true, null, 0, 0, 0, 0)
on conflict (source, widget_code) do nothing;

/*==============================================================*/
/* 默认布局（role_id = 0）                                       */
/*==============================================================*/

insert into uiam_widget_layout
    (id, role_id, role_name, name, items, version, enabled, remark,
     creater_id, create_ms, updater_id, update_ms)
values
    (1, 0, null, '默认布局',
     '[
        {"source":"uiam","code":"weather","size":"medium","x":0,"y":0},
        {"source":"uiam","code":"clock","size":"small","x":2,"y":0},
        {"source":"uiam","code":"clock-digital","size":"small","x":3,"y":0},
        {"source":"uiam","code":"calendar","size":"small","x":0,"y":1},
        {"source":"uiam","code":"user","size":"medium","x":1,"y":1},
        {"source":"uiam","code":"count","size":"small","x":3,"y":1},
        {"source":"uiam","code":"enabled","size":"small","x":0,"y":2},
        {"source":"uiam","code":"releases","size":"medium","x":1,"y":2},
        {"source":"uiam","code":"unpushed","size":"small","x":3,"y":2},
        {"source":"uiam","code":"apps","size":"large","x":0,"y":3},
        {"source":"uiam","code":"nodes","size":"large","x":2,"y":3},
        {"source":"uiam","code":"attention","size":"medium","x":0,"y":5}
      ]',
     1, true, '由 12 个内置组件按 4 列 first-fit 排布', 0, 0, 0, 0)
on conflict (role_id) do nothing;
