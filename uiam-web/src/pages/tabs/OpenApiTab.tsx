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
import { api, ApiError } from '../../lib/api'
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
  Route,
} from '../../lib/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import {
  IconArrowDown,
  IconArrowUp,
  IconEdit,
  IconPlus,
  IconRefresh,
  IconTerminal,
  IconTrash,
} from '../../components/icons'
import { Switch } from '../../components/Switch'
import { useToast } from '../../components/Toast'
import { Badge, cx, Empty, Field, Modal, Spinner } from '../../components/ui'

type SubTab = 'routes' | 'credentials' | 'rules' | 'logs' | 'debug'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

function scopeLabel(scope: string): string {
  if (scope === 'credential') return '授权级'
  if (scope === 'route_credential') return '路由 + 授权'
  if (scope === 'global') return '全局'
  return scope
}

function formatMs(ms: number): string {
  if (!ms) return '—'
  const d = new Date(ms)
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
            <Spinner size={14} /> 加载中…
          </div>
        ) : tab === 'routes' ? (
          <RoutesPanel
            gatewayId={gatewayId}
            listeners={listeners}
            rows={apiRoutes}
            onChanged={onChanged}
          />
        ) : tab === 'credentials' ? (
          <CredentialsPanel gatewayId={gatewayId} rows={credentials} onChanged={onChanged} />
        ) : tab === 'rules' ? (
          <RulesPanel
            gatewayId={gatewayId}
            rows={rules}
            credentials={credentials}
            routes={routes}
            apiRoutes={apiRoutes}
            onChanged={onChanged}
          />
        ) : tab === 'logs' ? (
          <LogsPanel gatewayCode={gatewayCode} credentials={credentials} />
        ) : (
          <DebugPanel
            gatewayId={gatewayId}
            credentials={credentials}
            apiRoutes={apiRoutes}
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
  rows,
  onChanged,
}: {
  gatewayId: string
  listeners: Listener[]
  rows: OpenApiRoute[]
  onChanged: () => void
}) {
  const toast = useToast()
  const [editing, setEditing] = useState<OpenApiRoute | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<OpenApiRoute | null>(null)
  const [busy, setBusy] = useState(false)

  const listenerLabel = (id: string) => {
    const l = listeners.find((x) => x.id === id)
    return l ? `${l.kind === 1 ? 'HTTP' : 'TCP'} · ${l.id}` : id
  }

  const toggle = async (row: OpenApiRoute) => {
    try {
      await api.openApiRoute.update({ ...asRoutePayload(row), enabled: !row.enabled })
      toast.success(row.enabled ? 'API 路由已停用' : 'API 路由已启用')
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
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const move = async (row: OpenApiRoute, delta: -1 | 1) => {
    const group = rows
      .filter((r) => r.listenerId === row.listenerId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    const i = group.findIndex((r) => r.id === row.id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= group.length) return
    const ids = group.map((r) => r.id)
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    try {
      await api.openApiRoute.reorder(ids)
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    }
  }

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
      {rows.length === 0 ? (
        <Empty
          title="还没有开放 API 路由"
          description="一条路由同时描述调用方的 METHOD+路径前缀与网关转发目标；保存并发布后生效。"
        />
      ) : (
        <div className="table-wrap m-4 mt-0">
          <table className="tbl">
            <thead>
              <tr>
                <th>名称</th>
                <th className="w-[110px]">监听器</th>
                <th>调用方</th>
                <th>上游</th>
                <th className="w-[80px]">参数</th>
                <th className="w-[100px]">状态</th>
                <th className="w-[120px] text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="text-[12px] text-ink">
                    <div className="font-medium">{row.name}</div>
                    {row.remark && <div className="text-[11px] text-ink-mute">{row.remark}</div>}
                  </td>
                  <td className="mono text-[11.5px] text-ink-soft">{listenerLabel(row.listenerId)}</td>
                  <td className="mono text-[11.5px] text-ink-soft">
                    <span className="text-ink">{row.srcMethod}</span> {row.srcUri}
                  </td>
                  <td className="mono text-[11.5px] text-ink-soft">
                    <span className="text-ink">{row.destMethod}</span> {row.destAddr}
                    {row.destUri}
                  </td>
                  <td className="text-[11.5px]">{row.isBody ? 'body' : 'query'}</td>
                  <td>
                    <Switch
                      on={row.enabled}
                      onChange={() => void toggle(row)}
                      label={`启用 ${row.name}`}
                      onText="启用"
                      offText="停用"
                    />
                  </td>
                  <td>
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
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
      description="调用方路径按前缀匹配 METHOD:路径；上游地址只填 host 或 host:port。"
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
        <Field className="sm:col-span-2" label="调用方路径前缀" required>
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
  rows,
  onChanged,
}: {
  gatewayId: string
  rows: OpenApiCredential[]
  onChanged: () => void
}) {
  const toast = useToast()
  const [editing, setEditing] = useState<OpenApiCredential | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<OpenApiCredential | null>(null)
  const [busy, setBusy] = useState(false)

  const toggle = async (row: OpenApiCredential) => {
    try {
      await api.openApiCredential.update({ ...asCredentialPayload(row), enabled: !row.enabled })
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
      onChanged()
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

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
      {rows.length === 0 ? <Empty title="还没有开放 API 授权" description="先为旧调用方建立 authCode 与 SM2 公钥，再配置 API 路由。" /> : (
        <div className="table-wrap m-4 mt-0">
          <table className="tbl">
            <thead><tr><th className="w-[150px]">authCode</th><th className="w-[160px]">签名用户 ID</th><th>公钥</th><th className="w-[70px]">排序</th><th className="w-[110px]">状态</th><th>备注</th><th className="w-[90px] text-right">操作</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="mono font-medium text-ink">{row.code}</td>
                  <td className="mono text-[11.5px] text-ink-soft">{row.signUserId}</td>
                  <td className="mono max-w-[260px] truncate text-[11.5px] text-ink-mute" title={row.publicKey}>
                    {row.publicKey.length > 32 ? `${row.publicKey.slice(0, 32)}…` : row.publicKey}
                  </td>
                  <td>{row.sortOrder}</td>
                  <td>
                    <Switch
                      on={row.enabled}
                      onChange={() => void toggle(row)}
                      label={`启用 ${row.code}`}
                      onText="启用"
                      offText="停用"
                    />
                  </td>
                  <td className="text-[12px] text-ink-soft">{row.remark || '—'}</td>
                  <td><RowActions onEdit={() => setEditing(row)} onDelete={() => setDeleting(row)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
  const [remark, setRemark] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setCode(row?.code ?? '')
    setUserId(row?.signUserId ?? '')
    setPublicKey(row?.publicKey ?? '')
    setPrivateKey('')
    setSortOrder(row?.sortOrder ?? 0)
    setRemark(row?.remark ?? '')
  }, [open, row])

  const submit = async () => {
    if (!code.trim() || !userId.trim() || !publicKey.trim()) {
      toast.error('authCode、签名用户 ID、公钥不能为空')
      return
    }
    const payload: OpenApiCredentialPayload = {
      ...(row ? asCredentialPayload(row) : { gatewayId }),
      code: code.trim(),
      signUserId: userId.trim(),
      publicKey: publicKey.trim(),
      privateKey: privateKey.trim(),
      sortOrder,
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
        <Field label="排序号" hint="越小越优先选为响应签名身份"><input className="input" type="number" min={0} value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value))} /></Field>
        <Field label="备注"><input className="input" value={remark} onChange={(e) => setRemark(e.target.value)} /></Field>
      </div>
    </Modal>
  )
}

/* --------------------------------------------------------------- 限流 */

function RulesPanel({
  gatewayId,
  rows,
  credentials,
  routes,
  apiRoutes,
  onChanged,
}: {
  gatewayId: string
  rows: OpenApiRule[]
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
      onChanged()
    } catch (e) { toast.error((e as ApiError).message) }
  }
  const remove = async () => {
    if (!deleting) return
    setBusy(true)
    try {
      await api.openApiRule.remove(deleting.id)
      setDeleting(null)
      onChanged()
    } catch (e) { toast.error((e as ApiError).message) } finally { setBusy(false) }
  }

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
      {rows.length === 0 ? <Empty title="还没有限流规则" description="不配置规则时不限制调用次数；规则发布后与旧网关共用同一 Redis 计数键。" /> : (
        <div className="table-wrap m-4 mt-0">
          <table className="tbl">
            <thead><tr><th>资源编码</th><th className="w-[130px]">范围</th><th>方法/路径</th><th className="w-[90px]">额度</th><th className="w-[90px]">窗口</th><th className="w-[110px]">状态</th><th className="w-[90px] text-right">操作</th></tr></thead>
            <tbody>{rows.map((row) => (
              <tr key={row.id}>
                <td className="mono text-[11.5px] text-ink-soft" title={row.resourceCode}>{row.resourceCode}</td>
                <td><Badge>{scopeLabel(row.scope)}</Badge></td>
                <td className="mono text-[11.5px] text-ink-soft">{row.method || '—'} {row.path || ''}</td>
                <td>{row.quantity} 次</td>
                <td>{row.timeCycle} 秒</td>
                <td>
                  <Switch
                    on={row.enabled}
                    onChange={() => void toggle(row)}
                    label={`启用规则 ${row.resourceCode}`}
                    onText="启用"
                    offText="停用"
                  />
                </td>
                <td><RowActions onEdit={() => setEditing(row)} onDelete={() => setDeleting(row)} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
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
}: {
  gatewayCode: string
  credentials: OpenApiCredential[]
}) {
  const toast = useToast()
  const [data, setData] = useState<OpenApiCallLogPage | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(1)
  const [authCode, setAuthCode] = useState('')
  const [method, setMethod] = useState('')
  const [success, setSuccess] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [applied, setApplied] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(
        await api.openApiLog.page({
          gatewayCode,
          authCode: authCode.trim() || undefined,
          method: method || undefined,
          success: success === '' ? undefined : success === 'true',
          fromMs: from ? Date.parse(from) : undefined,
          toMs: to ? Date.parse(to) : undefined,
          page,
          pageSize: PAGE_SIZE,
        }),
      )
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setLoading(false)
    }
  }, [gatewayCode, authCode, method, success, from, to, page, toast])

  useEffect(() => {
    void load()
    // applied 只用来触发「查询」后的重新拉取
  }, [load, applied])

  const rows: OpenApiCallLog[] = data?.rows ?? []
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  return (
    <div className="p-4">
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Field label="authCode" className="w-[150px]">
          <input className="input mono" list="openapi-log-auth-codes" value={authCode} onChange={(e) => setAuthCode(e.target.value)} placeholder="全部" />
          <datalist id="openapi-log-auth-codes">
            {credentials.map((c) => <option key={c.id} value={c.code} />)}
          </datalist>
        </Field>
        <Field label="方法" className="w-[110px]">
          <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">全部</option>
            {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </Field>
        <Field label="结果" className="w-[110px]">
          <select className="input" value={success} onChange={(e) => setSuccess(e.target.value)}>
            <option value="">全部</option>
            <option value="true">成功</option>
            <option value="false">失败</option>
          </select>
        </Field>
        <Field label="起始时间" className="w-[190px]">
          <input className="input" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="结束时间" className="w-[190px]">
          <input className="input" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <button
          className="btn btn-primary btn-sm"
          onClick={() => {
            setPage(1)
            setApplied((v) => v + 1)
          }}
        >
          查询
        </button>
        <button className="btn btn-ghost btn-sm" onClick={() => void load()} title="刷新">
          <IconRefresh size={13} className={loading ? 'animate-spin' : ''} />
        </button>
        <span className="ml-auto text-[11.5px] text-ink-mute">
          网关标识 <span className="mono">{gatewayCode}</span>
          {data && <> · 共 {data.total} 条</>}
        </span>
      </div>

      {rows.length === 0 && !loading ? (
        <Empty title="还没有调用日志" description="gatex 会把每次开放 API 调用的结果发到 NATS，由 uiam 落库；只有真实调用才会产生日志。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th className="w-[150px]">时间</th>
                <th className="w-[70px]">结果</th>
                <th className="w-[70px]">方法</th>
                <th>请求路径</th>
                <th className="w-[120px]">authCode</th>
                <th>上游路径</th>
                <th className="w-[60px]">返回码</th>
                <th className="w-[60px]">HTTP</th>
                <th className="w-[70px]">耗时</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="mono text-[11px] text-ink-soft">{formatMs(row.createMs)}</td>
                  <td><Badge tone={row.success ? 'ok' : 'danger'}>{row.success ? '成功' : '失败'}</Badge></td>
                  <td className="mono text-[11.5px]">{row.method}</td>
                  <td className="mono max-w-[240px] truncate text-[11.5px] text-ink-soft" title={row.srcUri}>{row.srcUri}</td>
                  <td className="mono text-[11px] text-ink-soft">{row.authCode || '—'}</td>
                  <td className="mono max-w-[220px] truncate text-[11px] text-ink-mute" title={row.destUri ?? ''}>{row.destUri || '—'}</td>
                  <td className="mono text-[11.5px]">{row.result}</td>
                  <td className="mono text-[11.5px]">{row.httpStatus ?? '—'}</td>
                  <td className="text-[11.5px]">{row.costMs}ms</td>
                  <td className="max-w-[220px] truncate text-[11.5px] text-ink-soft" title={row.msg ?? ''}>{row.msg || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-3 flex items-center justify-end gap-2 text-[12px]">
        <span className="text-ink-mute">第 {data?.page ?? page} / {totalPages} 页</span>
        <button className="btn btn-sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>上一页</button>
        <button className="btn btn-sm" disabled={page >= totalPages || loading} onClick={() => setPage((p) => p + 1)}>下一页</button>
      </div>
    </div>
  )
}

/* --------------------------------------------------------------- 联调 */

function DebugPanel({
  gatewayId,
  credentials,
  apiRoutes,
}: {
  gatewayId: string
  credentials: OpenApiCredential[]
  apiRoutes: OpenApiRoute[]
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

  return (
    <div className="p-4">
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Field label="API 路由" className="w-[260px]" hint="选中后自动填方法与路径">
          <select className="input" onChange={(e) => prefill(e.target.value)} defaultValue="">
            <option value="">手动填写</option>
            {apiRoutes.map((r) => (
              <option key={r.id} value={r.id}>{`${r.name} · ${r.srcMethod} ${r.srcUri}`}</option>
            ))}
          </select>
        </Field>
        <Field label="授权" className="w-[170px]">
          <select className="input" value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
            <option value="">请选择</option>
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>{c.code}{c.enabled ? '' : '（停用）'}</option>
            ))}
          </select>
        </Field>
        <Field label="目标网关" className="w-[240px]" hint="gatex 的入口地址">
          <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </Field>
        <Field label="方法" className="w-[100px]">
          <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
            {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </Field>
        <Field label="路径" className="min-w-[220px] flex-1">
          <input className="input mono" value={path} onChange={(e) => setPath(e.target.value)} />
        </Field>
        <Field label="参数位置" className="w-[120px]">
          <select className="input" value={isBody ? 'body' : 'query'} onChange={(e) => setIsBody(e.target.value === 'body')}>
            <option value="body">body</option>
            <option value="query">query</option>
          </select>
        </Field>
      </div>
      <Field label="业务参数（JSON）">
        <textarea className="textarea mono" rows={5} value={bizParam} onChange={(e) => setBizParam(e.target.value)} />
      </Field>
      <div className="mt-2 flex items-center gap-2">
        <button className="btn btn-primary btn-sm" onClick={run} disabled={busy}>
          <IconTerminal size={13} /> {busy ? '发送中…' : '代签并发送'}
        </button>
        <span className="text-[11.5px] text-ink-mute">私钥只在服务端使用，不会出现在返回里。</span>
      </div>

      {result && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-[12px]">
            <Badge tone={result.responseStatus >= 200 && result.responseStatus < 300 ? 'ok' : 'danger'}>
              HTTP {result.responseStatus}
            </Badge>
            <span className="text-ink-mute">耗时 {result.costMs}ms</span>
            {result.signatureOk === true && <Badge tone="ok">响应签名通过</Badge>}
            {result.signatureOk === false && <Badge tone="danger">响应签名不通过</Badge>}
            {result.note && <span className="text-ink-mute">{result.note}</span>}
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <ResultBlock title={`请求 · ${result.requestMethod}`} text={result.requestUrl} json={result.requestApiTo} />
            <ResultBlock title="响应正文" text="" json={result.responseJson ?? result.responseBody} raw={result.responseBody} />
          </div>
          {result.responseBizParam !== undefined && result.responseBizParam !== null && (
            <ResultBlock title="响应业务参数" text="" json={result.responseBizParam} />
          )}
        </div>
      )}
    </div>
  )
}

function ResultBlock({
  title,
  text,
  json,
  raw,
}: {
  title: string
  text: string
  json: unknown
  raw?: string
}) {
  const body = raw && raw.length > 0 ? raw : JSON.stringify(json, null, 2)
  return (
    <div>
      <div className="mb-1 text-[11.5px] font-medium text-ink-soft">{title}</div>
      {text && <div className="mb-1 break-all font-mono text-[11px] text-ink-mute">{text}</div>}
      <pre className="max-h-[340px] overflow-auto rounded-lg border border-line bg-surface-2 p-2.5 font-mono text-[11px] leading-relaxed text-ink-soft">
        {body}
      </pre>
    </div>
  )
}
