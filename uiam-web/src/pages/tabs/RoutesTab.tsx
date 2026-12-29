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
 * ## 分组 + 服务端分页
 *
 * 一个监听器一张表，每张表各自走 `gateway-route/search/page`（`listener_id` 等值 +
 * `_page`/`_size`/`_orderBy=sort_no:asc`）。分组是页面结构，分页是服务端行为：
 * 前端不 slice、不在内存里过滤，列筛选由母版 `specColumnFilterParams` 变成后端条件。
 * 每组的筛选状态按 listener 分开存，组与组之间互不影响。
 */
import { useMemo, useState } from 'react'
import { api, ApiError } from '../../lib/api'
import { useServerPage } from '../../lib/use-server-page'
import { describeAddrs, describeMatcher, describeTo, shadowedBy } from '@/lib/config-format'
import { asRoutePayload } from '../../lib/payload'
import type { Listener, Route } from '../../lib/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { RouteForm } from '../../components/RouteForm'
import { useToast } from '../../components/Toast'
import { Badge, EmptyState, Switch } from '../../components/ui/primitives'
import { IconCopy, IconEdit, IconImport, IconPlus, IconTrash } from '../../components/icons'
import { SpecTable, specColumnFilterParams, type SpecColumn } from '../../components/SpecTable'
import type { ColumnFilterValues } from '../../components/crud/column-filter'
import { Section } from '../../components/ui'

import { listImportConfig } from '@/lib/list-import'

/** 列表导入：经 adm 代理走 IEH，逐行调用 `POST /uiam/gateway-route`。 */
const importConfig = listImportConfig({
  prefix: "/uiam/gateway-route",
  title: "网关路由",
  columns: [
    { label: "监听器ID", field: "listenerId", required: true },
    { label: "名称", field: "name", required: true },
    { label: "匹配配置JSON", field: "matcherJson", required: true },
    { label: "转发目标JSON", field: "toJson", required: true },
    { label: "日志配置JSON", field: "logJson" },
    { label: "过滤器JSON", field: "filtersJson" },
    { label: "超时JSON", field: "timeoutJson" },
    { label: "限流JSON", field: "limitJson" },
    { label: "接口文档JSON", field: "apiJson" },
    { label: "应用编码", field: "appCode" },
    { label: "身份模式", field: "identityMode" },
  ],
});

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
  /** 拓扑图那份全量路由：用来判断「上一条是否覆盖了这一条」，不驱动表格分页 */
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
  /** 写操作后让各组的表重新取数 */
  const [reloadTick, setReloadTick] = useState(0)

  const reload = () => {
    onChanged()
    setReloadTick((tick) => tick + 1)
  }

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
      reload()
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
      reload()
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
        {listeners.map((listener) => (
          <RouteGroupTable
            key={listener.id}
            listener={listener}
            columns={columns}
            filters={filtersByGroup[listener.id] ?? {}}
            onFiltersChange={(next) => setFiltersByGroup((prev) => ({ ...prev, [listener.id]: next }))}
            reloadTick={reloadTick}
            onReload={() => setReloadTick((tick) => tick + 1)}
            clipboardName={clipboardName}
            onPasteRoute={onPasteRoute}
            onCreate={openCreate}
          />
        ))}
      </div>

      <RouteForm
        open={open}
        listeners={listeners}
        route={editing}
        presetListenerId={presetListenerId}
        onClose={() => setOpen(false)}
        onSaved={reload}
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

/**
 * 一个监听器下的路由表。
 *
 * 单独成组件是为了让每组有**自己的** page/pageSize 与取数：分组是页面结构，
 * 分页必须落在每张表自己的请求上（hook 不能在循环里调用）。
 */
function RouteGroupTable({
  listener,
  columns,
  filters,
  onFiltersChange,
  reloadTick,
  onReload,
  clipboardName,
  onPasteRoute,
  onCreate,
}: {
  listener: Listener
  columns: SpecColumn<Route>[]
  filters: ColumnFilterValues
  onFiltersChange: (next: ColumnFilterValues) => void
  reloadTick: number
  onReload: () => void
  clipboardName?: string | null
  onPasteRoute: (listenerId: string) => void
  onCreate: (listenerId: string) => void
}) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const filterParams = useMemo(() => specColumnFilterParams(columns, filters), [columns, filters])

  const { rows, total, loading, error } = useServerPage<Route>(
    '/uiam/gateway-route',
    {
      listener_id: listener.id,
      _page: page,
      _size: pageSize,
      // 顺序即语义：分页必须带稳定排序，否则翻页会重复/漏行
      _orderBy: 'sort_no:asc',
      ...filterParams,
    },
    reloadTick,
  )

  return (
    <Section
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
      description={`${total} 条路由，按顺序匹配，先命中先生效`}
      actions={
        <div className="flex items-center gap-1.5">
          <button
            className="btn btn-sm"
            disabled={!clipboardName}
            onClick={() => onPasteRoute(listener.id)}
            title={clipboardName ? `把剪贴板里的「${clipboardName}」粘到这个监听器` : '剪贴板里还没有路由'}
          >
            <IconImport size={13} /> 粘贴路由
          </button>
          <button className="btn btn-sm" onClick={() => onCreate(listener.id)}>
            <IconPlus size={13} /> 新建路由
          </button>
        </div>
      }
    >
      <div className="border-t border-line">
        <SpecTable<Route>
          importConfig={importConfig}
          pageKey="uiam.gateway.routes"
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          onReload={onReload}
          fill={false}
          sortable={false}
          columnFilters={filters}
          onColumnFiltersChange={(next) => {
            onFiltersChange(next)
            setPage(1)
          }}
          toolbarLeft={error ? <span className="text-[11.5px] text-danger">{error}</span> : null}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (next, size) => {
              if (size !== pageSize) {
                setPageSize(size)
                setPage(1)
              } else {
                setPage(next)
              }
            },
          }}
          locale={{
            emptyText:
              total === 0 && Object.keys(filters).length === 0 ? (
                <EmptyState title="该监听器下还没有路由" description="没有路由时，所有请求会落到 404。" />
              ) : (
                <EmptyState title="没有匹配的路由" description="换个筛选条件，或清空表头漏斗。" />
              ),
          }}
        />
      </div>
    </Section>
  )
}
