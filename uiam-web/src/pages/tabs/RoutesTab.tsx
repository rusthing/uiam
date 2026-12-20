/**
 * 路由表：按监听器分组，组内按 sort_no 排序。
 *
 * 这里最容易被忽略的事实是**顺序即语义**——同一监听器下前面的先匹配，
 * 一条 `Prefix /` 放在前面会把后面所有规则吃掉。sort_no 由服务端维护、
 * 不再展示，但排序仍按它走；`shadowedBy` 判断「上一条是否真的覆盖了这条的路径」。
 *
 * 想更直观地改顺序请用拓扑图（同一个 tab 的「图形」视图），它把顺序画成纵向位置；
 * 这个表格保留下来，是因为十几条路由横着扫比看图快。
 *
 * 表格走母版 `SpecTable`：分组仍在页面（每个监听器一个 section），列筛选、列设置、
 * 密度、分页交给母版；筛选用 `filterSpecRows` 在内存里过，与拼参数同一套口径。
 */
import { useMemo, useState } from 'react'
import { api, ApiError } from '../../lib/api'
import { describeAddrs, describeMatcher, describeTo, shadowedBy } from '../../lib/format'
import { asRoutePayload } from '../../lib/payload'
import type { Listener, Route } from '../../lib/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { RouteForm } from '../../components/RouteForm'
import { useToast } from '../../components/Toast'
import { Badge, EmptyState, Switch } from '../../components/ui/primitives'
import { IconCopy, IconEdit, IconImport, IconPlus, IconTrash } from '../../components/icons'
import { SpecTable, filterSpecRows, type SpecColumn } from '../../components/SpecTable'
import type { ColumnFilterValues } from '../../components/crud/column-filter'
import { Section } from '../../components/ui'

export function RoutesTab({
  listeners,
  routes,
  loading,
  clipboardName,
  onCopyRoute,
  onPasteRoute,
  onChanged,
}: {
  listeners: Listener[]
  routes: Route[]
  loading: boolean
  /** 剪贴板里那条路由的名字；为空表示没复制过 */
  clipboardName?: string | null
  onCopyRoute: (route: Route) => void
  onPasteRoute: (listenerId: string) => void
  onChanged: () => void
}) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Route | null>(null)
  const [presetListenerId, setPresetListenerId] = useState<string | undefined>(undefined)
  const [removing, setRemoving] = useState<Route | null>(null)
  /** 每个监听器一张表，筛选状态按监听器分开存（分组之间互不影响）。 */
  const [filtersByGroup, setFiltersByGroup] = useState<Record<string, ColumnFilterValues>>({})

  const grouped = useMemo(() => {
    return listeners.map((listener) => ({
      listener,
      routes: routes
        .filter((r) => r.listenerId === listener.id)
        .sort((a, b) => a.sortNo - b.sortNo || a.id.localeCompare(b.id)),
    }))
  }, [listeners, routes])

  const openCreate = (listenerId: string) => {
    setEditing(null)
    setPresetListenerId(listenerId)
    setOpen(true)
  }

  const openEdit = (route: Route) => {
    setEditing(route)
    setPresetListenerId(undefined)
    setOpen(true)
  }

  const toggle = async (route: Route) => {
    try {
      await api.route.update({ ...asRoutePayload(route), enabled: !route.enabled })
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const remove = async () => {
    if (!removing) return
    try {
      await api.route.remove(removing.id)
      toast.success('路由已删除')
      setRemoving(null)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const columns: SpecColumn<Route>[] = useMemo(
    () => [
      {
        key: 'name',
        dataIndex: 'name',
        title: '名称',
        width: 150,
        fixed: 'left',
        className: 'font-medium text-ink',
        filter: { required: true, placeholder: '名称包含…' },
      },
      {
        key: 'matcher',
        title: '匹配条件',
        minWidth: 260,
        filter: { field: 'matcher_json', placeholder: '匹配式包含…' },
        render: (_value, route) => {
          const prev = routes
            .filter((r) => r.listenerId === route.listenerId)
            .sort((a, b) => a.sortNo - b.sortNo || a.id.localeCompare(b.id))
            .find((r) => r.sortNo < route.sortNo)
          const shadowed = Boolean(
            prev && prev.enabled && route.enabled && shadowedBy(prev.matcherJson, route.matcherJson),
          )
          return (
            <div className="flex flex-col gap-0.5">
              <span className="mono text-[11.5px] text-ink-soft">{describeMatcher(route.matcherJson)}</span>
              {shadowed && (
                <span className="text-[11px] text-warn">
                  上一条「{describeMatcher(prev?.matcherJson)}」会吃掉这条
                </span>
              )}
              {route.auth === true && !route.apiJson && (
                <span className="text-[11px] text-warn">需认证 · 需令牌</span>
              )}
              {route.auth === false && !route.apiJson && (
                <span className="text-[11px] text-ink-soft">显式免认证</span>
              )}
              {route.apiJson && <span className="text-[11px] text-accent">旧开放 API · SM2 验签</span>}
            </div>
          )
        },
      },
      {
        key: 'to',
        title: '转发目标',
        minWidth: 220,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: { field: 'to_json', placeholder: '目标包含…' },
        render: (_value, route) => describeTo(route.toJson),
      },
      {
        key: 'enabled',
        dataIndex: 'enabled',
        title: '状态',
        width: 110,
        fixed: 'right',
        hideable: false,
        toggle: true,
        filter: true,
        render: (_value, route) => (
          <Switch
            checked={route.enabled}
            onChange={() => void toggle(route)}
            ariaLabel="启用路由"
            onText="启用"
            offText="停用"
          />
        ),
      },
      {
        key: 'actions',
        title: '操作',
        width: 128,
        fixed: 'right',
        hideable: false,
        align: 'right',
        render: (_value, route) => (
          <div className="flex justify-end gap-1">
            <button className="btn btn-ghost btn-sm !px-1.5" onClick={() => onCopyRoute(route)} title="复制路由">
              <IconCopy size={13} />
            </button>
            <button className="btn btn-ghost btn-sm !px-1.5" onClick={() => openEdit(route)} title="编辑">
              <IconEdit size={13} />
            </button>
            <button
              className="btn btn-ghost btn-sm !px-1.5 text-ink-mute hover:text-danger"
              onClick={() => setRemoving(route)}
              title="删除"
            >
              <IconTrash size={13} />
            </button>
          </div>
        ),
      },
    ],
    [routes],
  )

  if (loading) {
    return <div className="px-1 py-10 text-center text-[13px] text-muted">加载中…</div>
  }

  if (listeners.length === 0) {
    return (
      <EmptyState
        title="先建监听器，再建路由"
        description="路由挂在监听器下，生成配置时按监听器归组。"
      />
    )
  }

  return (
    <>
      <div className="grid gap-4">
        {grouped.map(({ listener, routes: rows }) => {
          const filters = filtersByGroup[listener.id] ?? {}
          const filtered = filterSpecRows(rows, columns, filters, (route, key) => {
            if (key === 'matcher') return describeMatcher(route.matcherJson)
            if (key === 'to') return describeTo(route.toJson)
            return (route as unknown as Record<string, unknown>)[key]
          })
          return (
            <Section
              key={listener.id}
              title={
                <span className="flex items-center gap-2">
                  <Badge tone={listener.kind === 1 ? 'accent' : 'warn'}>
                    {listener.kind === 1 ? 'HTTP' : 'TCP'}
                  </Badge>
                  <span className="mono text-[12px] text-ink-soft">
                    {describeAddrs(listener.addrsJson).join(' · ') || '未配置地址'}
                  </span>
                  {!listener.enabled && <Badge tone="neutral">监听器已停用</Badge>}
                </span>
              }
              description={`${rows.length} 条路由，按顺序匹配，先命中先生效`}
              actions={
                <div className="flex items-center gap-1.5">
                  <button
                    className="btn btn-sm"
                    disabled={!clipboardName}
                    onClick={() => onPasteRoute(listener.id)}
                    title={
                      clipboardName ? `把剪贴板里的「${clipboardName}」粘到这个监听器` : '剪贴板里还没有路由'
                    }
                  >
                    <IconImport size={13} /> 粘贴路由
                  </button>
                  <button className="btn btn-sm" onClick={() => openCreate(listener.id)}>
                    <IconPlus size={13} /> 新建路由
                  </button>
                </div>
              }
            >
              <div className="border-t border-line">
                <SpecTable<Route>
                  pageKey="uiam.gateway.routes"
                  columns={columns}
                  dataSource={filtered}
                  rowKey="id"
                  fill={false}
                  sortable={false}
                  columnFilters={filters}
                  onColumnFiltersChange={(next) =>
                    setFiltersByGroup((prev) => ({ ...prev, [listener.id]: next }))
                  }
                  locale={{
                    emptyText:
                      rows.length === 0 ? (
                        <EmptyState
                          title="该监听器下还没有路由"
                          description="没有路由时，所有请求会落到 404。"
                        />
                      ) : (
                        <EmptyState title="没有匹配的路由" description="换个筛选条件，或清空表头漏斗。" />
                      ),
                  }}
                />
              </div>
            </Section>
          )
        })}
      </div>

      <RouteForm
        open={open}
        listeners={listeners}
        route={editing}
        presetListenerId={presetListenerId}
        onClose={() => setOpen(false)}
        onSaved={onChanged}
      />

      <ConfirmDialog
        open={Boolean(removing)}
        title="删除路由"
        danger
        confirmText="删除"
        description={
          <>
            将删除路由 <b>{removing?.name}</b>。删除后需要重新发布才会影响线上。
          </>
        }
        onCancel={() => setRemoving(null)}
        onConfirm={remove}
      />
    </>
  )
}
