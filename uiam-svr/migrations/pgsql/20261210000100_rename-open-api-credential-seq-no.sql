-- 开放 API 授权的顺序号列改名为 sort_order，符合命名规范。
-- 已初始化的库（由 20261210000000_add-open-api.sql 建表）执行 rename，数据原样保留；
-- 新建库（create-table-pgsql.sql 已经使用 sort_order）不做事。

do $$
begin
    if exists (
        select 1 from information_schema.columns
        where table_schema = current_schema()
          and table_name = 'uiam_open_api_credential'
          and column_name = 'seq_no'
    ) and not exists (
        select 1 from information_schema.columns
        where table_schema = current_schema()
          and table_name = 'uiam_open_api_credential'
          and column_name = 'sort_order'
    ) then
        alter table uiam_open_api_credential rename column seq_no to sort_order;
    elsif not exists (
        select 1 from information_schema.columns
        where table_schema = current_schema()
          and table_name = 'uiam_open_api_credential'
          and column_name = 'sort_order'
    ) then
        alter table uiam_open_api_credential add column sort_order INT4 not null default 0;
    end if;
end $$;

comment on column uiam_open_api_credential.sort_order is '响应签名身份取排序号最小的启用授权';
