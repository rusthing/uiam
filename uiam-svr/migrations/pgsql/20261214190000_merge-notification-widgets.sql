-- 将「我的消息」「我的报警」两张卡合并为一个「通知」组件。
--
-- 旧卡保留目录行但停用：历史布局里若仍有旧 code，前端 v13 会移除并补新卡；
-- 这里同步清理角色/默认布局，避免旧 id 落到内置渲染的空分支。
-- 只给「曾经有旧卡」的布局补通知卡：用户如果早已手动删掉两张卡，不再强行加回。

insert into uiam_widget
    (id, source, app_code, widget_code, name, description, category,
     render_type, render_target, default_size, sizes, perm_urn, sort_order, enabled,
     remark, creater_id, create_ms, updater_id, update_ms)
select coalesce(max(id), 0) + 1, 'uiam', null, 'notifications', '通知',
       '在一个面板里查看消息与报警，支持筛选、搜索和全部已读', '消息', 'builtin', null,
       'large', 'small,medium,large,xl', null, 52, true, null, 0, 0, 0, 0
from uiam_widget
on conflict (source, widget_code) do nothing;

update uiam_widget
set enabled = false,
    update_ms = extract(epoch from now())::bigint * 1000
where source = 'uiam'
  and widget_code in ('my-messages', 'my-alarms')
  and enabled = true;

with cleaned as (
    select
        id,
        items::jsonb as old_items,
        coalesce(
            (
                select jsonb_agg(element)
                from jsonb_array_elements(items::jsonb) as element
                where coalesce(element->>'code', element->>'id') not in ('my-messages', 'my-alarms')
            ),
            '[]'::jsonb
        ) as new_items,
        exists (
            select 1
            from jsonb_array_elements(items::jsonb) as element
            where coalesce(element->>'code', element->>'id') in ('my-messages', 'my-alarms')
        ) as had_old
    from uiam_widget_layout
), replaced as (
    select
        id,
        case
            when had_old and not (new_items @> '[{"code":"notifications"}]'::jsonb)
                then new_items || jsonb_build_array(
                    jsonb_build_object(
                        'source', 'uiam', 'code', 'notifications', 'size', 'large',
                        'x', 0, 'y', 200
                    )
                )
            else new_items
        end as items,
        had_old
    from cleaned
)
update uiam_widget_layout as layout
set items = replaced.items::text,
    version = greatest(layout.version, 13),
    update_ms = extract(epoch from now())::bigint * 1000
from replaced
where layout.id = replaced.id
  and replaced.had_old;
