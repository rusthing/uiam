-- 修正 20261214190000 合并通知组件时使用的占位坐标 y=200。
-- 该坐标超出可视桌面，导致默认/角色布局虽然包含通知卡，用户却看不到。
-- 只处理 notifications；x/y 归零后由前端按已有卡片占位寻找最近空位，
-- 不重排其它卡片，也不恢复用户已手动删除的组件。

update uiam_widget_layout
set items = (
        select jsonb_agg(
            case
                when element->>'code' = 'notifications'
                    and coalesce((element->>'y')::numeric, 0) >= 100
                then element || jsonb_build_object('x', 0, 'y', 0)
                else element
            end
        )
        from jsonb_array_elements(items::jsonb) as element
    )::text,
    version = greatest(version, 14),
    update_ms = extract(epoch from now())::bigint * 1000
where items::jsonb @> '[{"code":"notifications"}]'::jsonb
  and exists (
      select 1
      from jsonb_array_elements(items::jsonb) as element
      where element->>'code' = 'notifications'
        and coalesce((element->>'y')::numeric, 0) >= 100
  );
