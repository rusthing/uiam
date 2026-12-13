-- 桌面新增「我的消息」「我的报警」两个内置组件。
-- 数据来源是 msg-svr 的当前登录用户收件箱，不依赖 alarm 管理菜单权限。
-- 只补目录和角色级布局；uiam_user_pref 中用户自己保存的桌面不在此修改，
-- 前端 layout v12 会为旧个人布局一次性补入，用户手动删除后不会反复加回。

insert into uiam_widget
    (id, source, app_code, widget_code, name, description, category,
     render_type, render_target, default_size, sizes, perm_urn, sort_order, enabled,
     remark, creater_id, create_ms, updater_id, update_ms)
select coalesce(max(id), 0) + 1, 'uiam', null, 'my-messages', '我的消息',
       '查看投递给我的普通消息并标记已读', '消息', 'builtin', null,
       'medium', 'small,medium,large,xl', null, 52, true, null, 0, 0, 0, 0
from uiam_widget
on conflict (source, widget_code) do nothing;

insert into uiam_widget
    (id, source, app_code, widget_code, name, description, category,
     render_type, render_target, default_size, sizes, perm_urn, sort_order, enabled,
     remark, creater_id, create_ms, updater_id, update_ms)
select coalesce(max(id), 0) + 1, 'uiam', null, 'my-alarms', '我的报警',
       '查看投递给我的报警通知并标记已读', '消息', 'builtin', null,
       'medium', 'small,medium,large,xl', null, 53, true, null, 0, 0, 0, 0
from uiam_widget
on conflict (source, widget_code) do nothing;

-- 已有默认/角色布局：仅当数组中尚无对应 code 时追加，避免重复执行产生双卡。
-- 不重排已有坐标，前端加载时会为重叠/越界的新卡片自动找空位。
update uiam_widget_layout
set items = (
        case
            when not (items::jsonb @> '[{"source":"uiam","code":"my-messages"}]'::jsonb)
                then items::jsonb || jsonb_build_array(
                    jsonb_build_object(
                        'source', 'uiam', 'code', 'my-messages', 'size', 'medium',
                        'x', 0, 'y', 200
                    )
                )
            else items::jsonb
        end
    )::text,
    version = greatest(version, 12),
    update_ms = extract(epoch from now())::bigint * 1000
where not (items::jsonb @> '[{"source":"uiam","code":"my-messages"}]'::jsonb);

update uiam_widget_layout
set items = (items::jsonb || jsonb_build_array(
        jsonb_build_object(
            'source', 'uiam', 'code', 'my-alarms', 'size', 'medium',
            'x', 2, 'y', 200
        )
    ))::text,
    version = greatest(version, 12),
    update_ms = extract(epoch from now())::bigint * 1000
where not (items::jsonb @> '[{"source":"uiam","code":"my-alarms"}]'::jsonb);
