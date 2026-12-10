/**
 * 旧开放 API 接入管理：组织授权 + 资源限流。
 *
 * 路由本身仍在「图形/表格」里维护；这里只管理 ApiTo 的签名身份与旧资源规则。
 * 所有写操作只改数据库，发布后才进入 gatex 的 [open-api] 段。
 */
import { useEffect, useState } from 'react'
import { api, ApiError } from '../../lib/api'
import type {
  OpenApiCredential,
  OpenApiCredentialPayload,
  OpenApiRule,
  OpenApiRulePayload,
  Route,
} from '../../lib/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { IconEdit, IconPlus, IconTrash } from '../../components/icons'
import { Switch } from '../../components/Switch'
import { useToast } from '../../components/Toast'
import { Badge, cx, Empty, Field, Modal, Spinner } from '../../components/ui'

type SubTab = 'credentials' | 'rules'

function scopeLabel(scope: string): string {
  if (scope === 'credential') return '授权级'
  if (scope === 'route_credential') return '路由 + 授权'
  if (scope === 'global') return '全局'
  return scope
}

/**
 * 从 Prefix/Exact 的 urn 里取出旧限流需要的“源方法 + 源路径”。
 * 没限定方法的路由无法生成稳定的 METHOD:URI 资源编码，不在此列出。
 */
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

export function OpenApiTab({
  gatewayId,
  credentials,
  rules,
  routes,
  loading,
  onChanged,
}: {
  gatewayId: string
  credentials: OpenApiCredential[]
  rules: OpenApiRule[]
  routes: Route[]
  loading: boolean
  onChanged: () => void
}) {
  const [tab, setTab] = useState<SubTab>('credentials')
  return (
    <div className="cfg-tables openapi-tab">
      <section className="panel overflow-hidden">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="seg">
            <button className={cx('seg-item', tab === 'credentials' && 'on')} onClick={() => setTab('credentials')}>
              接入授权 <Badge>{credentials.length}</Badge>
            </button>
            <button className={cx('seg-item', tab === 'rules' && 'on')} onClick={() => setTab('rules')}>
              限流规则 <Badge>{rules.length}</Badge>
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
        ) : tab === 'credentials' ? (
          <CredentialsPanel gatewayId={gatewayId} rows={credentials} onChanged={onChanged} />
        ) : (
          <RulesPanel
            gatewayId={gatewayId}
            rows={rules}
            credentials={credentials}
            routes={routes}
            onChanged={onChanged}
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
      {rows.length === 0 ? <Empty title="还没有开放 API 授权" description="先为旧调用方建立 authCode 与 SM2 公钥，再把路由切到开放 API。" /> : (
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
      <Field label="响应签名私钥" hint={row ? '留空保留原私钥；只有显式清除才需要提交 null（当前表单不清除）' : '仅本网关作为响应方时需要'}>
        <input className="input mono" type="password" autoComplete="new-password" value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} placeholder={row ? '留空不修改' : '可稍后配置'} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="排序号" hint="越小越优先选为响应签名身份"><input className="input" type="number" min={0} value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value))} /></Field>
        <Field label="备注"><input className="input" value={remark} onChange={(e) => setRemark(e.target.value)} /></Field>
      </div>
    </Modal>
  )
}

function RulesPanel({
  gatewayId,
  rows,
  credentials,
  routes,
  onChanged,
}: {
  gatewayId: string
  rows: OpenApiRule[]
  credentials: OpenApiCredential[]
  routes: Route[]
  onChanged: () => void
}) {
  const toast = useToast()
  const [editing, setEditing] = useState<OpenApiRule | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<OpenApiRule | null>(null)
  const [busy, setBusy] = useState(false)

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
        <RuleForm open gatewayId={gatewayId} row={editing} credentials={credentials} routes={routes}
          onClose={() => { setCreating(false); setEditing(null) }} onSaved={onChanged} />
      )}
      <ConfirmDialog open={Boolean(deleting)} title="删除限流规则" danger confirmText="删除" busy={busy}
        description={`确认删除规则「${deleting?.resourceCode ?? ''}」？`}
        onCancel={() => setDeleting(null)} onConfirm={remove} />
    </>
  )
}

function RuleForm({
  open, gatewayId, row, credentials, routes, onClose, onSaved,
}: {
  open: boolean
  gatewayId: string
  row: OpenApiRule | null
  credentials: OpenApiCredential[]
  routes: Route[]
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

  const apiRoutes = routes.flatMap((route) =>
    routeSources(route).map((source) => ({
      key: `${source.method}:${source.path}`,
      label: `${route.name} · ${source.method} ${source.path}`,
    })),
  )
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
          <Field label="API 路由" hint="只列出明确限定 HTTP 方法的开放 API 路由；找不到时可在下方粘贴旧资源编码。">
            <select className="input" value={routeKey} onChange={(e) => { setRouteKey(e.target.value); setManualResource('') }}>
              <option value="">手动填写资源编码</option>
              {apiRoutes.map((r) => <option key={r.label} value={r.key}>{r.label}</option>)}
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
