-- 全局选项：站点标题、图标等平台级配置。
-- 与 uiam_user_pref 分开：后者按用户隔离，站点身份必须对登录页与所有用户一致。
-- 表中不预置 site_title / site_icon：缺行即使用代码默认值，恢复默认时删除对应行。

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
