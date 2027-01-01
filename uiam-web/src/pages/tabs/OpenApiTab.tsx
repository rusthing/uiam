/**
 * 开放 API：独立路由 + 接入授权 + 限流规则 + 调用日志 + 联调。
 *
 * 路由从普通路由表里独立出来（对齐旧 ADM_API_ROUTE）：一条记录同时表达
 * 「调用方怎么进来」和「网关转发到哪」，渲染时合成为 access-policy=api 的
 * 网关路由。其余四块都是配套能力：
 * - 接入授权：authCode / SM2 密钥，决定验签与响应签名身份
 * - 限流规则：沿用旧 Redis 计数键
 * - 调用日志：gatex 经 NATS 上报，只读
 * - 联调：后端代签代发，私钥不出后端
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, ApiError, searchList, searchValues } from '../../lib/api'
import { useServerPage } from '../../lib/use-server-page'
import type {
  Listener,
  OpenApiCallLog,
  OpenApiCallLogPage,
  OpenApiCredential,
  OpenApiCredentialPayload,
  OpenApiDebugResult,
  OpenApiRoute,
  OpenApiRoutePayload,
  OpenApiRule,
  OpenApiRulePayload,
  OrgOption,
  Route,
} from '../../lib/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import {
  IconArrowDown,
  IconArrowUp,
  IconCopy,
  IconEdit,
  IconPlus,
  IconTerminal,
  IconTrash,
} from '../../components/icons'
import { useToast } from '../../components/Toast'
import { cx, Field, Modal } from '../../components/ui'
import { Badge, EmptyState, Spinner, Switch } from '../../components/ui/primitives'
import { SpecTable, specColumnFilterParams, type SpecColumn, type SpecSort } from '../../components/SpecTable'
import { ResizeHandle, usePaneSize } from '@/components/ui/split-pane'
import type { ColumnFilterValues } from '../../components/crud/column-filter'

import { listImportConfig } from '@/lib/list-import'

/** 列表导入：经 adm 代理走 IEH，逐行调用 `POST /uiam/open-api-route`。 */
const openApiRouteImportConfig = listImportConfig({
  prefix: "/uiam/open-api-route",
  title: "开放API路由",
  columns: [
    { label: "网关ID", field: "gatewayId", required: true },
    { label: "监听器ID", field: "listenerId", required: true },
    { label: "名称", field: "name", required: true },
    { label: "源方法", field: "srcMethod", required: true },
    { label: "源路径", field: "srcUri", required: true },
    { label: "目标地址", field: "destAddr", required: true },
    { label: "目标方法", field: "destMethod", required: true },
    { label: "目标路径", field: "destUri", required: true },
    { label: "是否透传请求体", field: "isBody", kind: 3, required: true },
    { label: "备注", field: "remark" },
  ],
});

/** 列表导入：经 adm 代理走 IEH，逐行调用 `POST /uiam/open-api-credential`。 */
const openApiCredentialImportConfig = listImportConfig({
  prefix: "/uiam/open-api-credential",
  title: "开放API凭证",
  columns: [
    { label: "网关ID", field: "gatewayId", required: true },
    { label: "组织ID", field: "orgId" },
    { label: "凭证编码", field: "code", required: true },
    { label: "签名用户ID", field: "signUserId", required: true },
    { label: "公钥", field: "publicKey", required: true },
    { label: "私钥", field: "privateKey" },
    { label: "排序号", field: "sortOrder", kind: 1, required: true },
    { label: "备注", field: "remark" },
  ],
});

/** 列表导入：经 adm 代理走 IEH，逐行调用 `POST /uiam/open-api-rule`。 */
const openApiRuleImportConfig = listImportConfig({
  prefix: "/uiam/open-api-rule",
  title: "开放API规则",
  columns: [
    { label: "网关ID", field: "gatewayId", required: true },
    { label: "凭证ID", field: "credentialId" },
    { label: "资源编码", field: "resourceCode", required: true },
    { label: "作用域", field: "scope", required: true },
    { label: "方法", field: "method" },
    { label: "路径", field: "path" },
    { label: "配额", field: "quantity", kind: 1, required: true },
    { label: "时间周期（秒）", field: "timeCycle", kind: 1, required: true },
    { label: "备注", field: "remark" },
  ],
});

type SubTab = 'routes' | 'credentials' | 'rules' | 'logs' | 'debug'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** 打开重放防护时的默认窗口：5 分钟，够覆盖时钟漂移又不至于放行太久 */
const DEFAULT_REPLAY_WINDOW_MS = 300_000

function scopeLabel(scope: string): string {
  if (scope === 'credential') return '授权级'
  if (scope === 'route_credential') return '路由 + 授权'
  if (scope === 'global') return '全局'
  return scope
}

function formatMs(ms: number | string): string {
  const value = typeof ms === 'number' ? ms : Number(ms)
  if (!Number.isFinite(value) || value <= 0) return '—'
  const d = new Date(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 从 Prefix/Exact 的 urn 里取出旧限流需要的「源方法 + 源路径」 */
function routeSources(route: Route): Array<{ method: string; path: string }> {
  try {
    const matcher = JSON.parse(route.matcherJson) as { urn?: unknown }
    const urns = Array.isArray(matcher.urn) ? matcher.urn : []
    return urns.flatMap((urn) => {
      const text = typeof urn === 'string'
        ? urn
        : urn && typeof urn === 'object'
          ? `${String((urn as Record<string, unknown>).method ?? '')}:${String((urn as Record<string, unknown>).url ?? '')}`
          : ''
      const matched = /^(GET|POST|PUT|DELETE|OPTIONS|HEAD|PATCH):(\/.*)$/i.exec(text)
      return matched ? [{ method: matched[1].toUpperCase(), path: matched[2] }] : []
    })
  } catch {
    return []
  }
}

function asCredentialPayload(row: OpenApiCredential): OpenApiCredentialPayload {
  return {
    id: row.id,
    gatewayId: row.gatewayId,
    orgId: row.orgId ?? null,
    code: row.code,
    signUserId: row.signUserId,
    publicKey: row.publicKey,
    // VO 不回显私钥；PUT 全量时留空，后端保留原值。
    privateKey: '',
    sortOrder: row.sortOrder,
    replayProtect: row.replayProtect,
    replayWindowMs: row.replayWindowMs,
    remark: row.remark ?? null,
  }
}

function asRulePayload(row: OpenApiRule): OpenApiRulePayload {
  return {
    id: row.id,
    gatewayId: row.gatewayId,
    credentialId: row.credentialId ?? null,
    resourceCode: row.resourceCode,
    scope: row.scope,
    method: row.method ?? null,
    path: row.path ?? null,
    quantity: row.quantity,
    timeCycle: row.timeCycle,
    remark: row.remark ?? null,
  }
}

function asRoutePayload(row: OpenApiRoute): OpenApiRoutePayload {
  return {
    id: row.id,
    gatewayId: row.gatewayId,
    listenerId: row.listenerId,
    sortOrder: row.sortOrder,
    name: row.name,
    srcMethod: row.srcMethod,
    srcUri: row.srcUri,
    destAddr: row.destAddr,
    destMethod: row.destMethod,
    destUri: row.destUri,
    isBody: row.isBody,
    enabled: row.enabled,
    remark: row.remark ?? null,
  }
}

/** 授权下拉与日志统一用「组织名(authCode)」；组织尚未加载/已删除时退回 authCode */
function credentialLabel(
  credential: Pick<OpenApiCredential, 'code' | 'orgId'>,
  orgMap: Map<string, OrgOption>,
): string {
  const org = credential.orgId ? orgMap.get(credential.orgId) : undefined
  return org?.name ? `${org.name}(${credential.code})` : credential.code
}

export function OpenApiTab({
  gatewayId,
  gatewayCode,
  listeners,
  credentials,
  rules,
  routes,
  apiRoutes,
  loading,
  onChanged,
}: {
  gatewayId: string
  gatewayCode: string
  listeners: Listener[]
  credentials: OpenApiCredential[]
  rules: OpenApiRule[]
  routes: Route[]
  apiRoutes: OpenApiRoute[]
  loading: boolean
  onChanged: () => void
}) {
  const [tab, setTab] = useState<SubTab>('routes')
  const [orgs, setOrgs] = useState<OrgOption[]>([])

  useEffect(() => {
    let cancelled = false
    void api.org.list()
      .then((rows) => { if (!cancelled) setOrgs(rows) })
      .catch(() => { /* 组织名是增强信息，失败时各处退回 authCode，不打扰主流程 */ })
    return () => { cancelled = true }
  }, [])

  const orgMap = useMemo(() => new Map(orgs.map((org) => [org.id, org])), [orgs])
  const credentialByCode = useMemo(
    () => new Map(credentials.map((credential) => [credential.code, credential])),
    [credentials],
  )

  return (
    <div className="cfg-tables openapi-tab">
      <section className="panel overflow-hidden">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="seg">
            <button className={cx('seg-item', tab === 'routes' && 'on')} onClick={() => setTab('routes')}>
              API 路由 <Badge>{apiRoutes.length}</Badge>
            </button>
            <button className={cx('seg-item', tab === 'credentials' && 'on')} onClick={() => setTab('credentials')}>
              接入授权 <Badge>{credentials.length}</Badge>
            </button>
            <button className={cx('seg-item', tab === 'rules' && 'on')} onClick={() => setTab('rules')}>
              限流规则 <Badge>{rules.length}</Badge>
            </button>
            <button className={cx('seg-item', tab === 'logs' && 'on')} onClick={() => setTab('logs')}>
              调用日志
            </button>
            <button className={cx('seg-item', tab === 'debug' && 'on')} onClick={() => setTab('debug')}>
              <IconTerminal size={12} /> 接口联调
            </button>
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-mute">
            旧协议：authCode + requestTime + bizParam + SM2 签名；保存并发布后生效
          </p>
        </header>
        {loading ? (
          <div className="flex items-center gap-2 px-5 py-10 text-[13px] text-ink-mute">
            <Spinner label="加载中" />
          </div>
        ) : tab === 'routes' ? (
          <RoutesPanel gatewayId={gatewayId} listeners={listeners} onChanged={onChanged} />
        ) : tab === 'credentials' ? (
          <CredentialsPanel gatewayId={gatewayId} onChanged={onChanged} />
        ) : tab === 'rules' ? (
          <RulesPanel
            gatewayId={gatewayId}
            credentials={credentials}
            routes={routes}
            apiRoutes={apiRoutes}
            onChanged={onChanged}
          />
        ) : tab === 'logs' ? (
          <LogsPanel
            gatewayCode={gatewayCode}
            credentials={credentials}
            orgMap={orgMap}
            credentialByCode={credentialByCode}
          />
        ) : (
          <DebugPanel
            gatewayId={gatewayId}
            gatewayCode={gatewayCode}
            credentials={credentials}
            apiRoutes={apiRoutes}
            orgMap={orgMap}
          />
        )}
      </section>
    </div>
  )
}

function RowActions({ onEdit, onDelete }: { onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="flex justify-end gap-1">
      <button className="btn btn-ghost btn-sm !px-1.5" onClick={onEdit} title="编辑">
        <IconEdit size={13} />
      </button>
      <button
        className="btn btn-ghost btn-sm !px-1.5 text-ink-mute hover:text-danger"
        onClick={onDelete}
        title="删除"
      >
        <IconTrash size={13} />
      </button>
    </div>
  )
}

/* ------------------------------------------------------------- API 路由 */

function RoutesPanel({
  gatewayId,
  listeners,
  onChanged,
}: {
  gatewayId: string
  /** 全量监听器：只给「监听器」列和表单下拉用，不当列表数据 */
  listeners: Listener[]
  onChanged: () => void
}) {
  const toast = useToast()
  const [editing, setEditing] = useState<OpenApiRoute | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<OpenApiRoute | null>(null)
  const [busy, setBusy] = useState(false)
  // 本面板自己的刷新信号：写完之后当页要重新拉，不能指望父级那份全量缓存
  const [tick, setTick] = useState(0)

  const listenerLabel = (id: string) => {
    const l = listeners.find((x) => x.id === id)
    return l ? `${l.kind === 1 ? 'HTTP' : 'TCP'} · ${l.id}` : id
  }

  const toggle = async (row: OpenApiRoute) => {
    try {
      await api.openApiRoute.update({ ...asRoutePayload(row), enabled: !row.enabled })
      toast.success(row.enabled ? 'API 路由已停用' : 'API 路由已启用')
      setTick((v) => v + 1)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const remove = async () => {
    if (!deleting) return
    setBusy(true)
    try {
      await api.openApiRoute.remove(deleting.id)
      toast.success('API 路由已删除')
      setDeleting(null)
      setTick((v) => v + 1)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const move = async (row: OpenApiRoute, delta: -1 | 1) => {
    // 排序要整组 id 的顺序，本页只有 20 条，所以单独把该监听器下的整组拉回来看一眼；
    // 这是「算排序」用的瞬时数据，不是把列表搬回前端——表格本身仍是服务端分页。
    let group: OpenApiRoute[]
    try {
      group = await searchList<OpenApiRoute>('/uiam/open-api-route', {
        gateway_id: gatewayId,
        listener_id: row.listenerId,
        _size: 500,
        _orderBy: 'sort_no:asc',
      })
    } catch (e) {
      toast.error((e as ApiError).message)
      return
    }
    const i = group.findIndex((r) => r.id === row.id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= group.length) return
    const ids = group.map((r) => r.id)
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    try {
      await api.openApiRoute.reorder(ids)
      setTick((v) => v + 1)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const columns: SpecColumn<OpenApiRoute>[] = useMemo(
    () => [
      {
        key: 'name',
        dataIndex: 'name',
        title: '名称',
        width: 200,
        fixed: 'left',
        filter: { required: true, placeholder: '名称包含…' },
        render: (value, row) => (
          <>
            <div className="font-medium text-ink">{String(value)}</div>
            {row.remark && <div className="text-[11px] text-muted">{row.remark}</div>}
          </>
        ),
      },
      {
        key: 'listenerId',
        dataIndex: 'listenerId',
        title: '监听器',
        width: 120,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: {
          required: true,
          field: 'listener_id',
          dbValues: true,
          options: listeners.map((listener) => ({ value: listener.id, label: listenerLabel(listener.id) })),
        },
        render: (value) => listenerLabel(String(value)),
      },
      {
        key: 'src',
        title: '调用方',
        minWidth: 240,
        className: 'mono text-[11.5px] text-ink-soft',
        // 合成列拆不开两列筛，就按路径那一段（src_uri）包含匹配，方法用后一列看
        filter: { required: false, field: 'src_uri', placeholder: '调用方路径包含…' },
        render: (_v, row) => (
          <>
            <span className="text-ink">{row.srcMethod}</span> {row.srcUri}
          </>
        ),
      },
      {
        key: 'dest',
        title: '上游',
        minWidth: 240,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: { required: false, field: 'dest_addr', placeholder: '上游地址包含…' },
        render: (_v, row) => (
          <>
            <span className="text-ink">{row.destMethod}</span> {row.destAddr}
            {row.destUri}
          </>
        ),
      },
      {
        key: 'isBody',
        dataIndex: 'isBody',
        title: '参数',
        width: 90,
        filter: {
          field: 'is_body',
          options: [
            { value: 'true', label: 'body' },
            { value: 'false', label: 'query' },
          ],
        },
        render: (value) => (value ? 'body' : 'query'),
      },
      {
        key: 'enabled',
        dataIndex: 'enabled',
        title: '状态',
        width: 110,
        fixed: 'right',
        toggle: true,
        filter: true,
        render: (_v, row) => (
          <Switch
            checked={row.enabled}
            onChange={() => void toggle(row)}
            ariaLabel={`启用 ${row.name}`}
            onText="启用"
            offText="停用"
          />
        ),
      },
      {
        key: 'actions',
        title: '操作',
        width: 150,
        fixed: 'right',
        hideable: false,
        align: 'right',
        render: (_v, row) => (
          <div className="flex justify-end gap-1">
            <button className="btn btn-ghost btn-sm !px-1.5" onClick={() => void move(row, -1)} title="上移">
              <IconArrowUp size={12} />
            </button>
            <button className="btn btn-ghost btn-sm !px-1.5" onClick={() => void move(row, 1)} title="下移">
              <IconArrowDown size={12} />
            </button>
            <button className="btn btn-ghost btn-sm !px-1.5" onClick={() => setEditing(row)} title="编辑">
              <IconEdit size={13} />
            </button>
            <button
              className="btn btn-ghost btn-sm !px-1.5 text-ink-mute hover:text-danger"
              onClick={() => setDeleting(row)}
              title="删除"
            >
              <IconTrash size={13} />
            </button>
          </div>
        ),
      },
    ],
    [listeners],
  )

  const filterParams = useMemo(
    () => specColumnFilterParams(columns, columnFilters),
    [columns, columnFilters],
  )
  /** 监听器列的数据库值筛选：固定当前网关范围，与列表同口径 */
  const loadRouteColumnValues = useMemo(
    () =>
      (query: { field: string; keyword?: string; limit?: number; withCount?: boolean }) =>
        searchValues('/uiam/open-api-route', {
          gateway_id: gatewayId,
          _field: query.field,
          _value: query.keyword || undefined,
          _limit: query.limit,
          _withCount: query.withCount ? '1' : undefined,
        }),
    [gatewayId],
  )
  const { rows: pageRows, total, loading: pageLoading } = useServerPage<OpenApiRoute>(
    '/uiam/open-api-route',
    {
      gateway_id: gatewayId,
      _page: page,
      _size: pageSize,
      _orderBy: 'sort_no:asc',
      ...filterParams,
    },
    tick,
  )

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
          <IconPlus size={13} /> 新增 API 路由
        </button>
        <span className="text-[11.5px] leading-relaxed text-ink-mute">
          独立维护，不再混在普通路由里；渲染时合成 access-policy=api 的路由，排在普通路由之后。
        </span>
      </div>
      <div className="border-t border-line">
        <SpecTable<OpenApiRoute>
          importConfig={openApiRouteImportConfig}
          pageKey="uiam.gateway.openapi-routes"
          columns={columns}
          dataSource={pageRows}
          rowKey="id"
          onReload={() => setTick((value) => value + 1)}
          fill={false}
          sortable={false}
          columnFilters={columnFilters}
          onColumnFiltersChange={(next) => {
            setColumnFilters(next)
            setPage(1)
          }}
          loadColumnValues={loadRouteColumnValues}
          toolbarLeft={pageLoading ? <span className="text-[11.5px] text-muted">筛选中…</span> : null}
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
              total === 0 && Object.keys(columnFilters).length === 0 ? (
                <EmptyState title="还没有开放 API 路由" description="一条路由同时描述调用方的 METHOD+精确路径与网关转发目标；保存并发布后生效。" />
              ) : (
                <EmptyState title="没有匹配的记录" description="换个筛选条件，或清空表头漏斗。" />
              ),
          }}
        />
      </div>
      {(creating || editing) && (
        <RouteForm
          open
          gatewayId={gatewayId}
          listeners={listeners}
          row={editing}
          onClose={() => {
            setCreating(false)
            setEditing(null)
          }}
          onSaved={onChanged}
        />
      )}
      <ConfirmDialog
        open={Boolean(deleting)}
        title="删除开放 API 路由"
        danger
        confirmText="删除"
        busy={busy}
        description={`确认删除「${deleting?.name ?? ''}」（${deleting?.srcMethod ?? ''} ${deleting?.srcUri ?? ''}）？需要重新发布才影响线上。`}
        onCancel={() => setDeleting(null)}
        onConfirm={remove}
      />
    </>
  )
}

function RouteForm({
  open,
  gatewayId,
  listeners,
  row,
  onClose,
  onSaved,
}: {
  open: boolean
  gatewayId: string
  listeners: Listener[]
  row: OpenApiRoute | null
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [listenerId, setListenerId] = useState('')
  const [name, setName] = useState('')
  const [srcMethod, setSrcMethod] = useState('POST')
  const [srcUri, setSrcUri] = useState('')
  const [destAddr, setDestAddr] = useState('')
  const [destMethod, setDestMethod] = useState('POST')
  const [destUri, setDestUri] = useState('')
  const [isBody, setIsBody] = useState(true)
  const [remark, setRemark] = useState('')
  const [saving, setSaving] = useState(false)

  const httpListeners = listeners.filter((l) => l.kind === 1)

  useEffect(() => {
    if (!open) return
    setListenerId(row?.listenerId ?? httpListeners[0]?.id ?? '')
    setName(row?.name ?? '')
    setSrcMethod(row?.srcMethod ?? 'POST')
    setSrcUri(row?.srcUri ?? '')
    setDestAddr(row?.destAddr ?? '')
    setDestMethod(row?.destMethod ?? 'POST')
    setDestUri(row?.destUri ?? '')
    setIsBody(row?.isBody ?? true)
    setRemark(row?.remark ?? '')
  }, [open, row, httpListeners[0]?.id])

  const submit = async () => {
    if (!listenerId) return toast.error('请选择监听器')
    if (!name.trim() || !srcUri.trim() || !destAddr.trim() || !destUri.trim()) {
      return toast.error('名称、源路径、上游地址、上游路径不能为空')
    }
    if (!srcUri.startsWith('/') || !destUri.startsWith('/')) {
      return toast.error('源路径与上游路径都必须以 / 开头')
    }
    const payload: OpenApiRoutePayload = {
      ...(row ? asRoutePayload(row) : { gatewayId, listenerId }),
      listenerId,
      name: name.trim(),
      srcMethod,
      srcUri: srcUri.trim(),
      destAddr: destAddr.trim(),
      destMethod,
      destUri: destUri.trim(),
      isBody,
      remark: remark.trim() || null,
    }
    setSaving(true)
    try {
      if (row) await api.openApiRoute.update(payload)
      else await api.openApiRoute.add(payload)
      toast.success('API 路由已保存')
      onClose()
      onSaved()
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={720}
      title={row ? '编辑开放 API 路由' : '新增开放 API 路由'}
      description="调用方路径按 METHOD+精确路径匹配；上游地址只填 host 或 host:port。"
      footer={({ requestClose }) => (
        <>
          <button className="btn" onClick={requestClose}>取消</button>
          <button className="btn btn-primary" onClick={submit} disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </>
      )}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="监听器" required>
          <select className="input" value={listenerId} onChange={(e) => setListenerId(e.target.value)}>
            <option value="">请选择 HTTP 监听器</option>
            {httpListeners.map((l) => (
              <option key={l.id} value={l.id}>#{l.id} · {l.addrsJson}</option>
            ))}
          </select>
        </Field>
        <Field label="名称" required hint="只给人看，不参与匹配">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="调用方方法" required>
          <select className="input" value={srcMethod} onChange={(e) => setSrcMethod(e.target.value)}>
            {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </Field>
        <Field className="sm:col-span-2" label="调用方路径" required>
          <input className="input mono" value={srcUri} onChange={(e) => setSrcUri(e.target.value)} placeholder="/open-api/person/save" />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="上游地址" required hint="example: 10.0.0.12:8080">
          <input className="input mono" value={destAddr} onChange={(e) => setDestAddr(e.target.value)} />
        </Field>
        <Field label="上游方法" required>
          <select className="input" value={destMethod} onChange={(e) => setDestMethod(e.target.value)}>
            {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </Field>
      </div>
      <Field label="上游路径" required hint="精确路径，可带固定 query">
        <input className="input mono" value={destUri} onChange={(e) => setDestUri(e.target.value)} placeholder="/person/save" />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="业务参数位置">
          <label className="flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" checked={isBody} onChange={(e) => setIsBody(e.target.checked)} />
            放 body（关闭则一级字段逐项放 query）
          </label>
        </Field>
        <Field label="备注"><input className="input" value={remark} onChange={(e) => setRemark(e.target.value)} /></Field>
      </div>
    </Modal>
  )
}

/* --------------------------------------------------------------- 授权 */

function CredentialsPanel({
  gatewayId,
  onChanged,
}: {
  gatewayId: string
  onChanged: () => void
}) {
  const toast = useToast()
  const [editing, setEditing] = useState<OpenApiCredential | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<OpenApiCredential | null>(null)
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)

  const toggle = async (row: OpenApiCredential) => {
    try {
      await api.openApiCredential.update({ ...asCredentialPayload(row), enabled: !row.enabled })
      setTick((v) => v + 1)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }
  const remove = async () => {
    if (!deleting) return
    setBusy(true)
    try {
      await api.openApiCredential.remove(deleting.id)
      toast.success('授权已删除')
      setDeleting(null)
      setTick((v) => v + 1)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const columns: SpecColumn<OpenApiCredential>[] = useMemo(
    () => [
      {
        key: 'code',
        dataIndex: 'code',
        title: 'authCode',
        width: 160,
        fixed: 'left',
        className: 'mono font-medium text-ink',
        filter: { required: true, placeholder: 'authCode 包含…' },
      },
      {
        key: 'signUserId',
        dataIndex: 'signUserId',
        title: '签名用户 ID',
        width: 170,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: { required: true, field: 'sign_user_id', placeholder: '用户 ID' },
      },
      {
        key: 'publicKey',
        dataIndex: 'publicKey',
        title: '公钥',
        minWidth: 260,
        ellipsis: true,
        className: 'mono text-[11.5px] text-muted',
        filter: { required: true, field: 'public_key', placeholder: '公钥包含…' },
        render: (value) => {
          const key = String(value)
          return key.length > 32 ? `${key.slice(0, 32)}…` : key
        },
      },
      {
        key: 'sortOrder',
        dataIndex: 'sortOrder',
        title: '排序',
        width: 80,
        align: 'right',
        filter: { type: 'number', required: true, field: 'sort_order', placeholder: '排序号' },
      },
      {
        key: 'enabled',
        dataIndex: 'enabled',
        title: '状态',
        width: 110,
        toggle: true,
        filter: true,
        render: (_v, row) => (
          <Switch
            checked={row.enabled}
            onChange={() => void toggle(row)}
            ariaLabel={`启用 ${row.code}`}
            onText="启用"
            offText="停用"
          />
        ),
      },
      {
        key: 'remark',
        dataIndex: 'remark',
        title: '备注',
        ellipsis: true,
        className: 'text-[12px] text-ink-soft',
        filter: { required: false, placeholder: '备注包含…' },
        render: (value) => (value ? String(value) : <span className="text-muted">—</span>),
      },
      {
        key: 'actions',
        title: '操作',
        width: 96,
        fixed: 'right',
        hideable: false,
        align: 'right',
        render: (_v, row) => <RowActions onEdit={() => setEditing(row)} onDelete={() => setDeleting(row)} />,
      },
    ],
    [],
  )

  const filterParams = useMemo(
    () => specColumnFilterParams(columns, columnFilters),
    [columns, columnFilters],
  )
  const { rows: pageRows, total, loading: pageLoading } = useServerPage<OpenApiCredential>(
    '/uiam/open-api-credential',
    {
      gateway_id: gatewayId,
      _page: page,
      _size: pageSize,
      _orderBy: 'sort_order:asc',
      ...filterParams,
    },
    tick,
  )

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
          <IconPlus size={13} /> 新增授权
        </button>
        <span className="text-[11.5px] leading-relaxed text-ink-mute">
          私钥只写不回显；排序号最小的启用授权负责响应签名。
        </span>
      </div>
      <div className="border-t border-line">
        <SpecTable<OpenApiCredential>
          importConfig={openApiCredentialImportConfig}
          pageKey="uiam.gateway.openapi-credentials"
          columns={columns}
          dataSource={pageRows}
          rowKey="id"
          onReload={() => setTick((value) => value + 1)}
          fill={false}
          sortable={false}
          columnFilters={columnFilters}
          onColumnFiltersChange={(next) => {
            setColumnFilters(next)
            setPage(1)
          }}
          toolbarLeft={pageLoading ? <span className="text-[11.5px] text-muted">筛选中…</span> : null}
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
              total === 0 && Object.keys(columnFilters).length === 0 ? (
                <EmptyState title="还没有开放 API 授权" description="先为旧调用方建立 authCode 与 SM2 公钥，再配置 API 路由。" />
              ) : (
                <EmptyState title="没有匹配的记录" description="换个筛选条件，或清空表头漏斗。" />
              ),
          }}
        />
      </div>
      {(creating || editing) && (
        <CredentialForm
          open
          gatewayId={gatewayId}
          row={editing}
          onClose={() => { setCreating(false); setEditing(null) }}
          onSaved={onChanged}
        />
      )}
      <ConfirmDialog
        open={Boolean(deleting)}
        title="删除开放 API 授权"
        danger
        confirmText="删除"
        busy={busy}
        description={`确认删除 authCode「${deleting?.code ?? ''}」？已被限流规则引用的授权不能删除。`}
        onCancel={() => setDeleting(null)}
        onConfirm={remove}
      />
    </>
  )
}

function CredentialForm({
  open,
  gatewayId,
  row,
  onClose,
  onSaved,
}: {
  open: boolean
  gatewayId: string
  row: OpenApiCredential | null
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [code, setCode] = useState('')
  const [userId, setUserId] = useState('')
  const [publicKey, setPublicKey] = useState('')
  const [privateKey, setPrivateKey] = useState('')
  const [sortOrder, setSortOrder] = useState(0)
  const [replayProtect, setReplayProtect] = useState(false)
  const [replayWindowMs, setReplayWindowMs] = useState(0)
  const [remark, setRemark] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setCode(row?.code ?? '')
    setUserId(row?.signUserId ?? '')
    setPublicKey(row?.publicKey ?? '')
    setPrivateKey('')
    setSortOrder(row?.sortOrder ?? 0)
    setReplayProtect(row?.replayProtect ?? false)
    setReplayWindowMs(row?.replayWindowMs ?? 0)
    setRemark(row?.remark ?? '')
  }, [open, row])

  const submit = async () => {
    if (!code.trim() || !userId.trim() || !publicKey.trim()) {
      toast.error('authCode、签名用户 ID、公钥不能为空')
      return
    }
    if (replayWindowMs < 0) {
      toast.error('重放窗口不能为负数（0 表示不校验）')
      return
    }
    const payload: OpenApiCredentialPayload = {
      ...(row ? asCredentialPayload(row) : { gatewayId }),
      code: code.trim(),
      signUserId: userId.trim(),
      publicKey: publicKey.trim(),
      privateKey: privateKey.trim(),
      sortOrder,
      replayProtect,
      replayWindowMs,
      remark: remark.trim() || null,
    }
    setSaving(true)
    try {
      if (row) await api.openApiCredential.update(payload)
      else await api.openApiCredential.add(payload)
      toast.success('授权已保存')
      onClose()
      onSaved()
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} width={640} title={row ? '编辑开放 API 授权' : '新增开放 API 授权'}
      description="密钥支持旧 Hex / Base64 / Hex+Base64 编码的 sm2p256v1 SEC1 点。"
      footer={({ requestClose }) => <>
        <button className="btn" onClick={requestClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} disabled={saving}>{saving ? '保存中…' : '保存'}</button>
      </>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="authCode" required><input className="input mono" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
        <Field label="签名用户 ID" required><input className="input mono" value={userId} onChange={(e) => setUserId(e.target.value)} /></Field>
      </div>
      <Field label="调用方公钥" required hint="用于验证请求签名"><textarea className="textarea mono" rows={3} value={publicKey} onChange={(e) => setPublicKey(e.target.value)} /></Field>
      <Field label="响应签名私钥" hint={row ? '留空保留原私钥；只有显式清除才需要提交 null（当前表单不清除）' : '仅本网关作为响应方时需要；接口联调会用它代签'}>
        <input className="input mono" type="password" autoComplete="new-password" value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} placeholder={row ? '留空不修改' : '可稍后配置'} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="重放防护" hint="开启后校验请求时间戳；只对当前 authCode 生效">
          <div className="flex items-center gap-2">
            <Switch
              checked={replayProtect}
              onChange={(next) => {
                setReplayProtect(next)
                // 打开开关却留着 0 等于没校验，补一个默认窗口
                if (next && replayWindowMs <= 0) setReplayWindowMs(DEFAULT_REPLAY_WINDOW_MS)
              }}
              ariaLabel="开启重放防护"
              onText="开启"
              offText="关闭"
            />
            <span className="text-[12.5px] text-ink-soft">
              {replayProtect ? `窗口 ${replayWindowMs} ms` : '不校验请求时间'}
            </span>
          </div>
        </Field>
        <Field label="重放窗口（毫秒）" hint="0 表示不校验；窗口越大越宽松">
          <input
            className="input"
            type="number"
            min={0}
            step={1000}
            value={replayWindowMs}
            onChange={(e) => setReplayWindowMs(Number(e.target.value))}
          />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="排序号" hint="越小越优先选为响应签名身份"><input className="input" type="number" min={0} value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value))} /></Field>
        <Field label="备注"><input className="input" value={remark} onChange={(e) => setRemark(e.target.value)} /></Field>
      </div>
    </Modal>
  )
}

/* --------------------------------------------------------------- 限流 */

function RulesPanel({
  gatewayId,
  credentials,
  routes,
  apiRoutes,
  onChanged,
}: {
  gatewayId: string
  credentials: OpenApiCredential[]
  routes: Route[]
  apiRoutes: OpenApiRoute[]
  onChanged: () => void
}) {
  const toast = useToast()
  const [editing, setEditing] = useState<OpenApiRule | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<OpenApiRule | null>(null)
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)

  const sources = useMemo(() => {
    const all = [
      ...routes.flatMap(routeSources),
      ...apiRoutes.map((r) => ({ method: r.srcMethod.toUpperCase(), path: r.srcUri })),
    ]
    const seen = new Set<string>()
    return all.filter((s) => {
      const key = `${s.method}:${s.path}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [routes, apiRoutes])

  const toggle = async (row: OpenApiRule) => {
    try {
      await api.openApiRule.update({ ...asRulePayload(row), enabled: !row.enabled })
      setTick((v) => v + 1)
      onChanged()
    } catch (e) { toast.error((e as ApiError).message) }
  }
  const remove = async () => {
    if (!deleting) return
    setBusy(true)
    try {
      await api.openApiRule.remove(deleting.id)
      setDeleting(null)
      setTick((v) => v + 1)
      onChanged()
    } catch (e) { toast.error((e as ApiError).message) } finally { setBusy(false) }
  }

  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const columns: SpecColumn<OpenApiRule>[] = useMemo(
    () => [
      {
        key: 'resourceCode',
        dataIndex: 'resourceCode',
        title: '资源编码',
        minWidth: 240,
        fixed: 'left',
        className: 'mono text-[11.5px] text-ink-soft',
        filter: { required: true, field: 'resource_code', placeholder: '资源编码包含…' },
      },
      {
        key: 'scope',
        dataIndex: 'scope',
        title: '范围',
        width: 130,
        filter: {
          field: 'scope',
          options: [
            { value: 'credential', label: '授权级' },
            { value: 'route_credential', label: '路由 + 授权' },
            { value: 'global', label: '全局' },
          ],
        },
        render: (value) => <Badge tone="neutral">{scopeLabel(String(value))}</Badge>,
      },
      {
        key: 'target',
        dataIndex: 'method',
        title: '方法 / 路径',
        minWidth: 220,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: {
          fields: [
            {
              label: '方法',
              field: 'method',
              type: 'text',
              required: false,
              options: METHODS.map((method) => ({ value: method, label: method })),
              placeholder: '方法',
            },
            { label: '路径', field: 'path', type: 'text', required: false, placeholder: '路径包含…' },
          ],
        },
        render: (_v, row) => `${row.method || '—'} ${row.path ?? ''}`.trim(),
      },
      {
        key: 'quantity',
        dataIndex: 'quantity',
        title: '额度',
        width: 90,
        align: 'right',
        filter: { type: 'number', required: true, field: 'quantity', placeholder: '次数' },
        render: (value) => `${String(value)} 次`,
      },
      {
        key: 'timeCycle',
        dataIndex: 'timeCycle',
        title: '窗口',
        width: 90,
        align: 'right',
        filter: { type: 'number', required: true, field: 'time_cycle', placeholder: '秒' },
        render: (value) => `${String(value)} 秒`,
      },
      {
        key: 'enabled',
        dataIndex: 'enabled',
        title: '状态',
        width: 110,
        fixed: 'right',
        toggle: true,
        filter: true,
        render: (_v, row) => (
          <Switch
            checked={row.enabled}
            onChange={() => void toggle(row)}
            ariaLabel={`启用规则 ${row.resourceCode}`}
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
        render: (_v, row) => <RowActions onEdit={() => setEditing(row)} onDelete={() => setDeleting(row)} />,
      },
    ],
    [],
  )

  const [sorts, setSorts] = useState<SpecSort[]>([])
  const orderBy = useMemo(() => {
    // 本端 kit 只承载共享元件，没有通用 table-sort；按组合列 SortState.fields 整组展开。
    if (sorts.length === 0) return 'id:asc'
    const parts: string[] = []
    const seen = new Set<string>()
    for (const item of sorts) {
      const fields = item.fields?.length ? item.fields : [item.field]
      for (const field of fields) {
        if (seen.has(field)) continue
        seen.add(field)
        parts.push(`${field}:${item.dir}`)
      }
    }
    for (const segment of ['id:asc']) {
      const field = segment.split(':')[0]
      if (seen.has(field)) continue
      seen.add(field)
      parts.push(segment)
    }
    return parts.join(',')
  }, [sorts])
  const filterParams = useMemo(
    () => specColumnFilterParams(columns, columnFilters),
    [columns, columnFilters],
  )
  const { rows: pageRows, total, loading: pageLoading } = useServerPage<OpenApiRule>(
    '/uiam/open-api-rule',
    {
      gateway_id: gatewayId,
      _page: page,
      _size: pageSize,
      _orderBy: orderBy,
      ...filterParams,
    },
    tick,
  )

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
          <IconPlus size={13} /> 新增限流规则
        </button>
        <span className="text-[11.5px] leading-relaxed text-ink-mute">
          固定窗口从首次请求开始计时；授权级与路由+授权级同时检查，Redis 故障按旧行为放行。
        </span>
      </div>
      <div className="border-t border-line">
        <SpecTable<OpenApiRule>
          importConfig={openApiRuleImportConfig}
          pageKey="uiam.gateway.openapi-rules"
          columns={columns}
          dataSource={pageRows}
          rowKey="id"
          onReload={() => setTick((value) => value + 1)}
          fill={false}
          sorts={sorts}
          onSortsChange={(next) => {
            setSorts(next)
            setPage(1)
          }}
          columnFilters={columnFilters}
          onColumnFiltersChange={(next) => {
            setColumnFilters(next)
            setPage(1)
          }}
          toolbarLeft={pageLoading ? <span className="text-[11.5px] text-muted">筛选中…</span> : null}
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
              total === 0 && Object.keys(columnFilters).length === 0 ? (
                <EmptyState title="还没有限流规则" description="不配置规则时不限制调用次数；规则发布后与旧网关共用同一 Redis 计数键。" />
              ) : (
                <EmptyState title="没有匹配的记录" description="换个筛选条件，或清空表头漏斗。" />
              ),
          }}
        />
      </div>
      {(creating || editing) && (
        <RuleForm open gatewayId={gatewayId} row={editing} credentials={credentials} sources={sources}
          onClose={() => { setCreating(false); setEditing(null) }} onSaved={onChanged} />
      )}
      <ConfirmDialog open={Boolean(deleting)} title="删除限流规则" danger confirmText="删除" busy={busy}
        description={`确认删除规则「${deleting?.resourceCode ?? ''}」？`}
        onCancel={() => setDeleting(null)} onConfirm={remove} />
    </>
  )
}

function RuleForm({
  open, gatewayId, row, credentials, sources, onClose, onSaved,
}: {
  open: boolean
  gatewayId: string
  row: OpenApiRule | null
  credentials: OpenApiCredential[]
  sources: Array<{ method: string; path: string }>
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [scope, setScope] = useState('credential')
  const [credentialId, setCredentialId] = useState('')
  const [routeKey, setRouteKey] = useState('')
  const [manualResource, setManualResource] = useState('')
  const [quantity, setQuantity] = useState(100)
  const [timeCycle, setTimeCycle] = useState(60)
  const [remark, setRemark] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setScope(row?.scope ?? 'credential')
    setCredentialId(row?.credentialId ?? '')
    setRouteKey(row?.method && row?.path ? `${row.method}:${row.path}` : '')
    setManualResource(row?.resourceCode ?? '')
    setQuantity(row?.quantity ?? 100)
    setTimeCycle(row?.timeCycle ?? 60)
    setRemark(row?.remark ?? '')
  }, [open, row])

  const submit = async () => {
    const credential = credentials.find((c) => c.id === credentialId)
    let [method, path] = routeKey.split(':', 2)
    let resourceCode = '*'
    if (scope === 'credential') {
      if (!credential) return toast.error('请选择授权')
      resourceCode = credential.code
    } else if (scope === 'route_credential') {
      if (!credential) return toast.error('请选择授权')
      if (!method || !path) {
        const raw = manualResource.trim()
        // 路径部分贪婪匹配到最后一个 :authCode 之前，允许路径中出现冒号。
        const matched = /^([A-Z]+):(\/.*):([^:]+)$/.exec(raw)
        if (!matched) return toast.error('资源编码应为 METHOD:/源路径:authCode')
        if (matched[3] !== credential.code) {
          return toast.error('资源编码末尾的 authCode 必须与所选授权一致')
        }
        method = matched[1]
        path = matched[2]
      }
      resourceCode = `${method}:${path}:${credential.code}`
    }
    const isRouteRule = scope === 'route_credential'
    const payload: OpenApiRulePayload = {
      ...(row ? asRulePayload(row) : { gatewayId }),
      credentialId: scope === 'global' ? null : credentialId || null,
      scope,
      resourceCode,
      method: isRouteRule ? method ?? null : null,
      path: isRouteRule ? path ?? null : null,
      quantity,
      timeCycle,
      remark: remark.trim() || null,
    }
    setSaving(true)
    try {
      if (row) await api.openApiRule.update(payload)
      else await api.openApiRule.add(payload)
      toast.success('限流规则已保存')
      onClose()
      onSaved()
    } catch (e) { toast.error((e as ApiError).message) } finally { setSaving(false) }
  }

  return (
    <Modal open={open} onClose={onClose} width={600} title={row ? '编辑限流规则' : '新增限流规则'}
      footer={({ requestClose }) => <><button className="btn" onClick={requestClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} disabled={saving}>{saving ? '保存中…' : '保存'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="规则范围" required>
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="credential">授权级（authCode）</option>
            <option value="route_credential">路由 + 授权级</option>
            <option value="global">全局（*）</option>
          </select>
        </Field>
        {scope !== 'global' && <Field label="授权" required>
          <select className="input" value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
            <option value="">请选择授权</option>
            {credentials.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
          </select>
        </Field>}
        {scope === 'route_credential' && <>
          <Field label="API 路由" hint="列出普通路由与独立 API 路由中明确限定 HTTP 方法的源；找不到时可手动填写旧资源编码。">
            <select className="input" value={routeKey} onChange={(e) => { setRouteKey(e.target.value); setManualResource('') }}>
              <option value="">手动填写资源编码</option>
              {sources.map((r) => <option key={`${r.method}:${r.path}`} value={`${r.method}:${r.path}`}>{`${r.method} ${r.path}`}</option>)}
            </select>
          </Field>
          {!routeKey && <Field className="sm:col-span-2" label="旧资源编码" required
            hint="格式 METHOD:/源路径:authCode；运行时按 METHOD:实际请求路径 前缀匹配。">
            <input className="input mono" value={manualResource} onChange={(e) => setManualResource(e.target.value)}
              placeholder="POST:/api/person/save:ORG_A" />
          </Field>}
        </>}
        <Field label="限制数" required><input className="input" type="number" min={1} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} /></Field>
        <Field label="时间窗口（秒）" required><input className="input" type="number" min={1} value={timeCycle} onChange={(e) => setTimeCycle(Number(e.target.value))} /></Field>
        <Field label="备注"><input className="input" value={remark} onChange={(e) => setRemark(e.target.value)} /></Field>
      </div>
    </Modal>
  )
}

/* --------------------------------------------------------------- 日志 */

const PAGE_SIZE = 50

function LogsPanel({
  gatewayCode,
  credentials,
  orgMap,
  credentialByCode,
}: {
  gatewayCode: string
  credentials: OpenApiCredential[]
  orgMap: Map<string, OrgOption>
  credentialByCode: Map<string, OpenApiCredential>
}) {
  const toast = useToast()
  const [data, setData] = useState<OpenApiCallLogPage | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(1)
  /** 条件全部落在表头列筛选里（规范 4a），不再单开一行搜索条。 */
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})

  const load = useCallback(async () => {
    setLoading(true)
    const enumOf = (key: string): string[] => {
      const value = columnFilters[key]
      return value && value.kind === 'enum' ? value.values : []
    }
    const rangeOf = (key: string) => {
      const value = columnFilters[key]
      return value && value.kind === 'date' ? value.range : undefined
    }
    const range = rangeOf('createMs')
    try {
      setData(
        await api.openApiLog.page({
          gatewayCode,
          authCode: enumOf('authCode')[0] || undefined,
          method: enumOf('method')[0] || undefined,
          success: enumOf('success')[0] ? enumOf('success')[0] === 'true' : undefined,
          fromMs: range?.start ? Date.parse(range.start) : undefined,
          toMs: range?.end ? Date.parse(range.end) : undefined,
          page,
          pageSize: PAGE_SIZE,
        }),
      )
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setLoading(false)
    }
  }, [gatewayCode, columnFilters, page, toast])

  useEffect(() => {
    void load()
  }, [load])

  const rows: OpenApiCallLog[] = data?.rows ?? []
  const total = data?.total ?? 0

  const columns: SpecColumn<OpenApiCallLog>[] = useMemo(
    () => [
      {
        key: 'createMs',
        dataIndex: 'createMs',
        title: '时间',
        sortable: false,
        filter: { field: 'create_ms', precision: 'datetime', placeholder: '调用时间' },
        render: (_v, row) => <span className="mono whitespace-nowrap text-[11px] text-ink-soft">{formatMs(row.createMs)}</span>,
      },
      {
        key: 'authCode',
        dataIndex: 'authCode',
        title: '组织',
        minWidth: 220,
        filter: {
          field: 'auth_code',
          options: [...credentials]
            .sort((a, b) => credentialLabel(a, orgMap).localeCompare(credentialLabel(b, orgMap), 'zh-CN'))
            .map((c) => ({ value: c.code, label: credentialLabel(c, orgMap) })),
        },
        render: (_v, row) => (
          <div className="truncate text-[11.5px] text-ink-soft" title={row.authCode ?? ''}>
            {row.authCode
              ? credentialLabel(credentialByCode.get(row.authCode) ?? { code: row.authCode }, orgMap)
              : '—'}
          </div>
        ),
      },
      {
        key: 'success',
        dataIndex: 'success',
        title: '结果',
        filter: {
          field: 'success',
          options: [
            { value: 'true', label: '成功' },
            { value: 'false', label: '失败' },
          ],
        },
        render: (_v, row) => <Badge tone={row.success ? 'success' : 'danger'}>{row.success ? '成功' : '失败'}</Badge>,
      },
      {
        key: 'method',
        dataIndex: 'method',
        title: '方法',
        filter: { field: 'method', options: METHODS.map((m) => ({ value: m, label: m })) },
        render: (_v, row) => <span className="mono text-[11.5px]">{row.method}</span>,
      },
      {
        key: 'srcUri',
        dataIndex: 'srcUri',
        title: '请求路径',
        minWidth: 240,
        ellipsis: true,
        render: (_v, row) => <span className="mono text-[11.5px] text-ink-soft" title={row.srcUri}>{row.srcUri}</span>,
      },
      {
        key: 'destUri',
        dataIndex: 'destUri',
        title: '上游路径',
        minWidth: 220,
        ellipsis: true,
        render: (_v, row) => <span className="mono text-[11px] text-ink-mute" title={row.destUri ?? ''}>{row.destUri || '—'}</span>,
      },
      {
        key: 'result',
        dataIndex: 'result',
        title: '返回码',
        filter: { field: 'result', placeholder: '业务码包含…', required: false },
        render: (_v, row) => <span className="mono text-[11.5px]">{row.result}</span>,
      },
      {
        key: 'httpStatus',
        dataIndex: 'httpStatus',
        title: 'HTTP',
        render: (_v, row) => <span className="mono text-[11.5px]">{row.httpStatus ?? '—'}</span>,
      },
      {
        key: 'costMs',
        dataIndex: 'costMs',
        title: '耗时',
        align: 'right',
        render: (_v, row) => <span className="tabular-nums text-[11.5px]">{row.costMs}ms</span>,
      },
      {
        key: 'msg',
        dataIndex: 'msg',
        title: '说明',
        minWidth: 220,
        ellipsis: true,
        render: (_v, row) => <span className="text-[11.5px] text-ink-soft" title={row.msg ?? ''}>{row.msg || '—'}</span>,
      },
    ],
    [credentials, orgMap, credentialByCode],
  )

  return (
    <div className="border-t border-line">
      <SpecTable<OpenApiCallLog>
        pageKey="uiam.gateway.openapi-logs"
        columns={columns}
        dataSource={rows}
        rowKey="id"
        fill={false}
        sortable={false}
        columnFilters={columnFilters}
        onColumnFiltersChange={(next) => {
          setColumnFilters(next)
          setPage(1)
        }}
        loading={loading}
        onReload={() => void load()}
        toolbarLeft={
          <>
            <span className="text-[11.5px] text-ink-mute">
              网关标识 <span className="mono">{gatewayCode}</span>
            </span>
            {loading ? <span className="text-[11.5px] text-muted">筛选中…</span> : null}
          </>
        }
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total,
          showSizeChanger: false,
          onChange: (next) => setPage(next),
        }}
        locale={{
          emptyText:
            total === 0 && Object.keys(columnFilters).length === 0 ? (
              <EmptyState
                title="还没有调用日志"
                description="gatex 会把每次开放 API 调用的结果发到 NATS，由 uiam 落库；只有真实调用才会产生日志。"
              />
            ) : (
              <EmptyState title="没有匹配的记录" description="换个筛选条件，或清空表头漏斗。" />
            ),
        }}
      />
    </div>
  )
}

/* --------------------------------------------------------------- 联调 */

function DebugPanel({
  gatewayId,
  gatewayCode,
  credentials,
  apiRoutes,
  orgMap,
}: {
  gatewayId: string
  gatewayCode: string
  credentials: OpenApiCredential[]
  apiRoutes: OpenApiRoute[]
  orgMap: Map<string, OrgOption>
}) {
  const toast = useToast()
  const [credentialId, setCredentialId] = useState('')
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:8080')
  const [method, setMethod] = useState('POST')
  const [path, setPath] = useState('/')
  const [bizParam, setBizParam] = useState('{}')
  const [isBody, setIsBody] = useState(true)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<OpenApiDebugResult | null>(null)

  useEffect(() => {
    if (!credentialId && credentials.length > 0) {
      setCredentialId(credentials.find((c) => c.enabled)?.id ?? credentials[0].id)
    }
  }, [credentialId, credentials])

  const prefill = (routeId: string) => {
    const route = apiRoutes.find((r) => r.id === routeId)
    if (!route) return
    setMethod(route.srcMethod)
    setPath(route.srcUri)
    setIsBody(route.isBody)
  }

  const run = async () => {
    if (!credentialId) return toast.error('请选择授权')
    let parsed: unknown
    try {
      parsed = JSON.parse(bizParam || '{}')
    } catch {
      return toast.error('业务参数不是合法 JSON')
    }
    setBusy(true)
    setResult(null)
    try {
      setResult(
        await api.openApi.debug({
          gatewayId,
          credentialId,
          baseUrl: baseUrl.trim(),
          method,
          path: path.trim(),
          bizParam: parsed,
          isBody,
        }),
      )
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const debugPane = usePaneSize({ storageKey: "uiam-openapi-debug.split", initial: 420, min: 320, max: 720 })
  const selectedCredential = credentials.find((c) => c.id === credentialId)
  const selectedRoute = apiRoutes.find((r) => `${r.srcMethod}:${r.srcUri}` === `${method}:${path}`)

  return (
    <div className="openapi-debug">
      {/* 左「构造请求」+ 右「响应与签名」是左右并列结构，中间给可拖动隔离栏（规范 7）。 */}
      <div className="flex min-h-[620px] flex-col lg:flex-row" style={{ ["--pane-w" as string]: `${debugPane.size}px` }}>
        {/* 左：请求构造。分区而不是把所有输入挤成一行。 */}
        <section className="border-b border-line p-5 lg:w-[var(--pane-w)] lg:shrink-0 lg:border-b-0 lg:border-r">
          <div className="mb-5 flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[14px] font-semibold text-ink">构造请求</h3>
              <p className="mt-1 text-[11.5px] text-ink-mute">选择已发布的 API 与组织授权，由 uiam 代签后经 gatex 转发。</p>
            </div>
            <span className="rounded-md bg-surface-sunken px-2 py-1 font-mono text-[10px] text-ink-mute">
              {gatewayCode}
            </span>
          </div>

          <div className="space-y-4">
            <Field label="API 路由">
              <select
                className="input"
                value={selectedRoute?.id ?? ''}
                onChange={(e) => {
                  if (!e.target.value) return
                  prefill(e.target.value)
                }}
              >
                <option value="">手动填写方法与路径</option>
                {apiRoutes.map((r) => (
                  <option key={r.id} value={r.id}>{`${r.name} · ${r.srcMethod} ${r.srcUri}`}</option>
                ))}
              </select>
            </Field>

            <Field label="组织授权" required>
              <select className="input" value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
                <option value="">请选择组织</option>
                {[...credentials]
                  .sort((a, b) => credentialLabel(a, orgMap).localeCompare(credentialLabel(b, orgMap), 'zh-CN'))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {credentialLabel(c, orgMap)}{c.enabled ? '' : '（停用）'}
                    </option>
                  ))}
              </select>
              {selectedCredential && (
                <div className="mt-1.5 flex items-center gap-2 text-[11px] text-ink-mute">
                  <span className="mono">{selectedCredential.code}</span>
                  <span>·</span>
                  <span>签名身份 {selectedCredential.signUserId}</span>
                </div>
              )}
            </Field>

            <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-2">
              <Field label="方法">
                <select className="input mono" value={method} onChange={(e) => setMethod(e.target.value)}>
                  {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </Field>
              <Field label="调用方路径" required>
                <input className="input mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/api/..." />
              </Field>
            </div>

            <Field label="gatex 入口" hint="uiam 服务端发起请求，需能访问该地址">
              <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            </Field>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-line-soft bg-surface-sunken/60 px-3 py-2">
              <div>
                <div className="text-[12px] text-ink-soft">业务参数位置</div>
                <div className="mt-0.5 text-[10.5px] text-ink-mute">
                  {isBody ? '一级字段放入 JSON 请求体' : '一级字段逐项放到 URL query'}
                </div>
              </div>
              <div className="seg !p-0.5">
                <button type="button" className={cx('seg-item !px-2.5 !py-1', !isBody && 'on')} onClick={() => setIsBody(false)}>Query</button>
                <button type="button" className={cx('seg-item !px-2.5 !py-1', isBody && 'on')} onClick={() => setIsBody(true)}>Body</button>
              </div>
            </div>

            <Field label="业务参数（JSON）">
              <textarea
                className="textarea mono min-h-[190px] resize-y text-[12px] leading-relaxed"
                rows={9}
                value={bizParam}
                spellCheck={false}
                onChange={(e) => setBizParam(e.target.value)}
              />
            </Field>

            <button className="btn btn-primary w-full justify-center" onClick={run} disabled={busy}>
              <IconTerminal size={14} /> {busy ? '签名并发送中…' : '代签并发送'}
            </button>
            <p className="text-center text-[10.5px] text-ink-mute">私钥只在服务端使用，不会出现在请求回显或响应中。</p>
          </div>
        </section>

        <div className="hidden lg:flex">
          <ResizeHandle
            direction="horizontal"
            onResize={(delta) => debugPane.setSize((current) => current + delta)}
            onReset={debugPane.reset}
            label="调整请求构造栏宽度"
          />
        </div>

        {/* 右：响应。未发送时显示请求摘要，避免一大片空白。 */}
        <section className="flex min-w-0 flex-col bg-surface-sunken/25 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[14px] font-semibold text-ink">响应与签名</h3>
              <p className="mt-1 text-[11.5px] text-ink-mute">上游返回、ApiTo 解码结果与本次代签请求。</p>
            </div>
            {result && (
              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <Badge tone={result.responseStatus >= 200 && result.responseStatus < 300 ? 'success' : 'danger'}>
                  HTTP {result.responseStatus}
                </Badge>
                <span className="rounded-md border border-line bg-surface-strong px-2 py-1 font-mono text-[10.5px] text-ink-soft">
                  {result.costMs} ms
                </span>
                {result.signatureOk === true && <Badge tone="success">响应签名通过</Badge>}
                {result.signatureOk === false && <Badge tone="danger">响应签名不通过</Badge>}
              </div>
            )}
          </div>

          {!result ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface-strong/50 p-8">
              <div className="max-w-[360px] text-center">
                <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-surface-sunken text-ink-mute">
                  <IconTerminal size={18} />
                </div>
                <div className="text-[13px] font-medium text-ink-soft">{busy ? '正在等待 gatex 响应…' : '准备就绪'}</div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-mute">
                  {busy ? '请求已由 uiam 发出，超时时间 10 秒。' : '选择路由和组织授权后发送；这里会展示响应正文、解码后的业务参数以及实际签名请求。'}
                </p>
                {!busy && (
                  <div className="mt-4 break-all rounded-lg bg-surface-sunken px-3 py-2 text-left font-mono text-[10.5px] leading-relaxed text-ink-mute">
                    {method} {baseUrl.replace(/\/$/, '')}{path}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="min-w-0 flex-1 space-y-4">
              {result.note && (
                <div className="rounded-lg border border-line bg-surface-strong px-3 py-2 text-[11.5px] text-ink-soft">{result.note}</div>
              )}
              <ResultBlock
                title="响应正文"
                text={result.responseStatus ? `HTTP ${result.responseStatus} · ${result.costMs}ms` : ''}
                json={result.responseJson ?? result.responseBody}
                raw={result.responseBody}
                emphasis
              />
              {result.responseBizParam !== undefined && result.responseBizParam !== null && (
                <ResultBlock title="响应业务参数（已解码）" text="" json={result.responseBizParam} />
              )}
              <ResultBlock title="实际请求" text={`${result.requestMethod} ${result.requestUrl}`} json={result.requestApiTo} />
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

function ResultBlock({
  title,
  text,
  json,
  raw,
  emphasis = false,
}: {
  title: string
  text: string
  json: unknown
  raw?: string
  emphasis?: boolean
}) {
  const formatted = useMemo(() => {
    if (raw) {
      try {
        return JSON.stringify(JSON.parse(raw), null, 2)
      } catch {
        return raw
      }
    }
    if (typeof json === 'string') {
      try {
        return JSON.stringify(JSON.parse(json), null, 2)
      } catch {
        return json
      }
    }
    return JSON.stringify(json, null, 2)
  }, [raw, json])

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="text-[11.5px] font-medium text-ink-soft">{title}</div>
        <button
          type="button"
          className="btn btn-ghost btn-sm !h-6 !px-1.5 text-[10.5px]"
          onClick={() => void navigator.clipboard?.writeText(formatted)}
          title="复制内容"
        >
          <IconCopy size={12} /> 复制
        </button>
      </div>
      {text && <div className="mb-1.5 break-all font-mono text-[10.5px] text-ink-mute">{text}</div>}
      <pre
        className={cx(
          'max-h-[360px] overflow-auto rounded-lg border p-3 font-mono text-[11px] leading-relaxed text-ink-soft',
          emphasis ? 'border-line bg-surface-strong' : 'border-line-soft bg-surface-sunken/60',
        )}
      >
        {formatted}
      </pre>
    </div>
  )
}
