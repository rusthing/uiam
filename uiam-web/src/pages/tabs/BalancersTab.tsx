/**
 * 负载均衡器：实例级全局 map，被路由按名字引用。
 *
 * `name` 是被引用的键，所以它必须独立成列；「被几条路由引用」比任何状态图标都重要——
 * 引用数为 0 不是错误（渲染只给告警），但基本可以确定是写错了名字或者忘了改路由。
 *
 * 启停在状态列的开关上，不在表单里。表单已抽到 `components/BalancerForm`，
 * 图里的节点也用同一个。
 *
 * 表格走母版 `SpecTable`，列筛选/列设置/密度/分页由它负责；本页只声明列。
 */
import { useMemo, useState } from 'react'
import { api, ApiError } from '../../lib/api'
import { describeBalancer, referencedBalancer } from '../../lib/format'
import { asBalancerPayload } from '../../lib/payload'
import type { Balancer, Route } from '../../lib/types'
import { BalancerForm } from '../../components/BalancerForm'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useToast } from '../../components/Toast'
import { Badge, EmptyState, Switch } from '../../components/ui/primitives'
import { IconEdit, IconPlus, IconTrash } from '../../components/icons'
import { SpecTable, filterSpecRows, type SpecColumn } from '../../components/SpecTable'
import type { ColumnFilterValues } from '../../components/crud/column-filter'
import { Section } from '../../components/ui'

export function BalancersTab({
  gatewayId,
  balancers,
  routes,
  loading,
  onChanged,
}: {
  gatewayId: string
  balancers: Balancer[]
  routes: Route[]
  loading: boolean
  onChanged: () => void
}) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Balancer | null>(null)
  const [removing, setRemoving] = useState<Balancer | null>(null)
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const refCount = (name: string) => routes.filter((r) => referencedBalancer(r.toJson) === name).length

  const toggle = async (balancer: Balancer) => {
    try {
      await api.balancer.update({ ...asBalancerPayload(balancer), enabled: !balancer.enabled })
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const remove = async () => {
    if (!removing) return
    try {
      await api.balancer.remove(removing.id)
      toast.success('负载均衡器已删除')
      setRemoving(null)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const columns: SpecColumn<Balancer>[] = useMemo(
    () => [
      {
        key: 'name',
        dataIndex: 'name',
        title: '名称',
        width: 160,
        fixed: 'left',
        className: 'mono font-medium text-ink',
        filter: { required: true, placeholder: '名称包含…' },
      },
      {
        key: 'type',
        title: '类型',
        width: 120,
        filter: { field: 'config_json', placeholder: '类型包含…' },
        render: (_value, balancer) => <Badge tone="neutral">{describeBalancer(balancer.configJson).type}</Badge>,
      },
      {
        key: 'backends',
        title: '后端 / 服务',
        minWidth: 260,
        filter: { field: 'config_json', placeholder: '后端包含…' },
        render: (_value, balancer) => {
          const info = describeBalancer(balancer.configJson)
          if (info.backends.length === 0) return <span className="text-[11.5px] text-muted">—</span>
          return (
            <div className="flex flex-wrap gap-1">
              {info.backends.slice(0, 4).map((b, i) => (
                <span
                  key={i}
                  className="mono rounded-md border border-line bg-sunken px-1.5 py-0.5 text-[11.5px] text-ink-soft"
                >
                  {b}
                </span>
              ))}
              {info.backends.length > 4 && (
                <span className="text-[11.5px] text-muted">+{info.backends.length - 4}</span>
              )}
            </div>
          )
        },
      },
      {
        key: 'refCount',
        title: '引用',
        width: 90,
        align: 'right',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (_value, balancer) => {
          const used = refCount(balancer.name)
          return used > 0 ? (
            <span className="text-ink-soft">{used}</span>
          ) : (
            <span className="text-[11.5px] text-warn" title="渲染时会给出告警">
              未被引用
            </span>
          )
        },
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
        render: (_value, balancer) => (
          <Switch
            checked={balancer.enabled}
            onChange={() => void toggle(balancer)}
            ariaLabel={`启用 ${balancer.name}`}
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
        render: (_value, balancer) => (
          <div className="flex justify-end gap-1">
            <button
              className="btn btn-ghost btn-sm !px-1.5"
              onClick={() => {
                setEditing(balancer)
                setOpen(true)
              }}
              title="编辑"
            >
              <IconEdit size={13} />
            </button>
            <button
              className="btn btn-ghost btn-sm !px-1.5 text-ink-mute hover:text-danger"
              onClick={() => setRemoving(balancer)}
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

  const filtered = useMemo(
    () =>
      filterSpecRows(balancers, columns, columnFilters, (balancer, key) => {
        if (key === 'refCount') return refCount(balancer.name)
        if (key === 'type') return describeBalancer(balancer.configJson).type
        if (key === 'backends') return describeBalancer(balancer.configJson).backends.join(' ')
        return (balancer as unknown as Record<string, unknown>)[key]
      }),
    [balancers, columns, columnFilters, routes],
  )
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize)

  return (
    <>
      <Section
        title="负载均衡器"
        description="实例内的全局配置，路由按名字引用。增删或修改后需要重启网关。"
        actions={
          <button
            className="btn btn-primary btn-sm"
            onClick={() => {
              setEditing(null)
              setOpen(true)
            }}
          >
            <IconPlus size={13} /> 新建
          </button>
        }
      >
        <div className="border-t border-line">
          <SpecTable<Balancer>
            pageKey="uiam.gateway.balancers"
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
                <Badge tone="neutral">{balancers.length} 个</Badge>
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
                balancers.length === 0 ? (
                  <EmptyState
                    title="还没有负载均衡器"
                    description="路由可以直接指向目标地址；需要多个后端或服务发现时再建负载均衡器。"
                  />
                ) : (
                  <EmptyState title="没有匹配的负载均衡器" description="换个筛选条件，或清空表头漏斗。" />
                ),
            }}
          />
        </div>
      </Section>

      <BalancerForm
        open={open}
        gatewayId={gatewayId}
        balancer={editing}
        onClose={() => setOpen(false)}
        onSaved={onChanged}
      />

      <ConfirmDialog
        open={Boolean(removing)}
        title="删除负载均衡器"
        danger
        confirmText="删除"
        description={
          <>
            将删除 <b className="mono">{removing?.name}</b>。
            若有路由仍在引用它，发布时会因为「负载均衡器不存在」被拒绝——
            这是有意的：宁可发不出去，也不要推一份网关装不起来的配置。
          </>
        }
        onCancel={() => setRemoving(null)}
        onConfirm={remove}
      />
    </>
  )
}
