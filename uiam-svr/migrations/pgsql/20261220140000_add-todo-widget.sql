-- 桌面「待办」卡片：OA 待办要能从桌面直接看到，不只挂在顶栏弹层里。
--
-- 目录行与内置定义保持一致（source=uiam, widget_code=todo）；历史布局统一补一张，
-- 并把 version 提到 15 —— 前端 v15 升级只在存档版本 < 15 时追加，用户后来手动删掉
-- 这张卡不会再被加回来。
--
-- 补卡时不写 x/y：交给前端 sanitizeItems 找第一个空位，避免像 v13 那样统一写死
-- y=200 把卡片放到可视区域之外。

insert into uiam_widget
    (id, source, app_code, widget_code, name, description, category,
     render_type, render_target, default_size, sizes, perm_urn, sort_order, enabled,
     remark, creater_id, create_ms, updater_id, update_ms)
select coalesce(max(id), 0) + 1, 'uiam', null, 'todo', '待办',
       '桌面上直接办待签收与已签收的任务，并看我发起走到哪一步', '工作', 'builtin', null,
       'medium', 'small,medium,large,xl', null, 53, true, null, 0, 0, 0, 0
from uiam_widget
on conflict (source, widget_code) do nothing;

with filled as (
    select
        id,
        case
            when items::jsonb @> '[{"code":"todo"}]'::jsonb then items::jsonb
            else items::jsonb || jsonb_build_array(
                jsonb_build_object('source', 'uiam', 'code', 'todo', 'size', 'medium')
            )
        end as items
    from uiam_widget_layout
)
update uiam_widget_layout as layout
set items = filled.items::text,
    version = greatest(layout.version, 15),
    update_ms = extract(epoch from now())::bigint * 1000
from filled
where layout.id = filled.id;
