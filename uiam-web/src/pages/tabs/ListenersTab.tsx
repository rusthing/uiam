/**
 * 监听器表：HTTP 与 TCP 同构（都是 addrs + routes），用 kind 区分。
 *
 * 监听地址不是普通字段——它在网关启动时绑定，改动属于结构性变更，发布会要求
 * 确认重启。这个后果写在表单里（ListenerForm），而不是等发布被拒了才说。
 *
 * 表单已抽到 `components/ListenerForm`：拓扑图里也能改监听器，两处各写一份迟早漂移。
 *
 * 表格走母版 `SpecTable`（与全站同一份实现）：列筛选、列设置、密度、全屏、分页都由
 * 它负责，本页只声明列。数据是本地已全量的，筛选用 `filterRowsByColumnFilters` 按
 * 同一套口径在内存里过，不另写一套判定。
 */
import { useMemo, useState } from 'react'
import { api, ApiError } from '../../lib/api'
import { describeAddrs } from '../../lib/format'
import { asListenerPayload } from '../../lib/payload'
import type { Listener, Route } from '../../lib/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ListenerForm } from '../../components/ListenerForm'
import { useToast } from '../../components/Toast'
import { Badge, EmptyState, Switch } from '../../components/ui/primitives'
import { IconEdit, IconPlus, IconTrash } from '../../components/icons'
import { SpecTable, filterSpecRows, type SpecColumn } from '../../components/SpecTable'
import type { ColumnFilterValues } from '../../components/crud/column-filter'
import { Section } from '../../components/ui'

export function ListenersTab({
  gatewayId,
  listeners,
  routes,
  loading,
  onChanged,
}: {
  gatewayId: string
  listeners: Listener[]
  routes: Route[]
  loading: boolean
  onChanged: () => void
}) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Listener | null>(null)
  const [removing, setRemoving] = useState<Listener | null>(null)
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const routeCount = (listenerId: string) => routes.filter((r) => r.listenerId === listenerId).length

  const openCreate = () => {
    setEditing(null)
    setOpen(true)
  }

  const openEdit = (listener: Listener) => {
    setEditing(listener)
    setOpen(true)
  }

  const toggle = async (listener: Listener) => {
    try {
      await api.listener.update({ ...asListenerPayload(listener), enabled: !listener.enabled })
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const remove = async () => {
    if (!removing) return
    try {
      await api.listener.remove(removing.id)
      toast.success('监听器已删除')
      setRemoving(null)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const columns: SpecColumn<Listener>[] = useMemo(
    () => [
      {
        key: 'sortNo',
        dataIndex: 'sortNo',
        title: '顺序',
        width: 68,
        align: 'right',
        className: 'font-mono text-muted',
        filter: { type: 'number', required: true },
      },
      {
        key: 'addrs',
        title: '监听地址',
        minWidth: 220,
        // 地址是 JSON 数组，筛选按"展开后的地址文本"匹配，与格子里看到的一致
        filter: { field: 'addrs_json', placeholder: '地址包含…' },
        render: (_value, listener) => {
          const addrs = describeAddrs(listener.addrsJson)
          if (addrs.length === 0) return <span className="text-[11.5px] text-danger">未配置地址</span>
          return (
            <div className="flex flex-wrap gap-1">
              {addrs.map((addr, i) => (
                <span
                  key={i}
                  className={
                    addr.endsWith('tls')
                      ? 'mono rounded-md border border-[color-mix(in_srgb,var(--ok)_35%,transparent)] bg-success-soft px-1.5 py-0.5 text-[11.5px] text-success'
                      : 'mono rounded-md border border-line bg-sunken px-1.5 py-0.5 text-[11.5px] text-ink-soft'
                  }
                >
                  {addr}
                </span>
              ))}
            </div>
          )
        },
      },
      {
        key: 'kind',
        dataIndex: 'kind',
        title: '类型',
        width: 88,
        filter: {
          options: [
            { value: '1', label: 'HTTP' },
            { value: '2', label: 'TCP' },
          ],
        },
        render: (value) => (
          <Badge tone={Number(value) === 1 ? 'accent' : 'warn'}>{Number(value) === 1 ? 'HTTP' : 'TCP'}</Badge>
        ),
      },
      {
        key: 'routeCount',
        title: '路由',
        width: 76,
        align: 'right',
        className: 'text-ink-soft',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (_value, listener) => routeCount(listener.id),
      },
      {
        key: 'remark',
        dataIndex: 'remark',
        title: '备注',
        ellipsis: true,
        className: 'text-ink-soft',
        filter: { required: false, placeholder: '备注包含…' },
        render: (value) => (value ? String(value) : '—'),
      },
      {
        key: 'enabled',
        dataIndex: 'enabled',
        title: '状态',
        width: 110,
        fixed: 'right',
        hideable: false,
        // 开关列：resolveColumnFilter 据此按布尔列处理，不提供「为空」（两态没有空值语义）
        toggle: true,
        filter: true,
        render: (_value, listener) => (
          <Switch
            checked={listener.enabled}
            onChange={() => void toggle(listener)}
            ariaLabel="启用监听器"
            onText="启用"
            offText="停用"
          />
        ),
      },
      {
        key: 'actions',
        title: '操作',
        width: 96,
        fixed: 'right',
        hideable: false,
        align: 'right',
        render: (_value, listener) => (
          <div className="flex justify-end gap-1">
            <button className="btn btn-ghost btn-sm !px-1.5" onClick={() => openEdit(listener)} title="编辑">
              <IconEdit size={13} />
            </button>
            <button
              className="btn btn-ghost btn-sm !px-1.5 text-ink-mute hover:text-danger"
              onClick={() => setRemoving(listener)}
              title="删除"
            >
              <IconTrash size={13} />
            </button>
          </div>
        ),
      },
    ],
    // routeCount 依赖 routes；openEdit/toggle 都是稳定闭包语义，重渲染重建即可
    [routes],
  )

  const filtered = useMemo(
    () =>
      filterSpecRows(listeners, columns, columnFilters, (listener, key) => {
        if (key === 'addrs') return describeAddrs(listener.addrsJson).join(' ')
        if (key === 'routeCount') return routeCount(listener.id)
        return (listener as unknown as Record<string, unknown>)[key]
      }),
    [listeners, columns, columnFilters, routes],
  )
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize)

  return (
    <>
      <Section
        title="监听器"
        description="HTTP 和 TCP 监听配置方式相同，类型决定写进 listeners 还是 tcp-listeners，顺序会影响匹配结果。"
        actions={
          <button className="btn btn-primary btn-sm" onClick={openCreate}>
            <IconPlus size={13} /> 新建监听器
          </button>
        }
      >
        <div className="border-t border-line">
          <SpecTable<Listener>
            pageKey="uiam.gateway.listeners"
            columns={columns}
            dataSource={pageRows}
            rowKey="id"
            loading={loading}
            fill={false}
            sortable={false}
            columnFilters={columnFilters}
            onColumnFiltersChange={(next) => {
              setColumnFilters(next)
              setPage(1)
            }}
            toolbarLeft={
              <>
                <Badge tone="neutral">{listeners.length} 个监听器</Badge>
                {Object.keys(columnFilters).length > 0 ? (
                  <span className="text-[11.5px] text-muted">筛出 {filtered.length} 个</span>
                ) : null}
              </>
            }
            pagination={{
              current: page,
              pageSize,
              total: filtered.length,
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
                listeners.length === 0 ? (
                  <EmptyState
                    title="还没有监听器"
                    description="没有监听器时，网关不会监听任何端口。"
                    action={
                      <button className="btn btn-primary btn-sm" onClick={openCreate}>
                        新建第一个监听器
                      </button>
                    }
                  />
                ) : (
                  <EmptyState title="没有匹配的监听器" description="换个筛选条件，或清空表头漏斗。" />
                ),
            }}
          />
        </div>
      </Section>

      <ListenerForm
        open={open}
        gatewayId={gatewayId}
        listener={editing}
        nextSort={listeners.length + 1}
        onClose={() => setOpen(false)}
        onSaved={onChanged}
      />

      <ConfirmDialog
        open={Boolean(removing)}
        title="删除监听器"
        danger
        confirmText="删除"
        description={
          <>
            将删除监听器{' '}
            <span className="mono">
              {removing ? describeAddrs(removing.addrsJson).join(', ') || `#${removing.id}` : ''}
            </span>
            ，其下 <b>{removing ? routeCount(removing.id) : 0}</b> 条路由会一并删除（外键级联）。
            删除后需要重新发布才会影响线上。
          </>
        }
        onCancel={() => setRemoving(null)}
        onConfirm={remove}
      />
    </>
  )
}
