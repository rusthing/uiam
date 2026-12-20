/**
 * 网关实例的新建 / 编辑弹窗。
 *
 * 一个实例对应 Consul KV 里的**一个 key**，所以 `consulKey` 是这个表单里最要命的
 * 字段：写错就是「发布显示成功、网关永远读不到」。这里给了明确提示，并把
 * 「环境前缀由服务端 `[consul] key-prefix` 补」这件事写清楚，避免有人手写成
 * `dev/xxx.toml` 之后又被打一遍前缀。
 *
 * ## 为什么分成「基本信息 / 认证 / 高级」三个标签
 *
 * 认证和高级配置原来都塞在一条长滚动里：字段一多，人要先滚到看不见的地方才知道
 * 该填什么；而「从 adm 拉取公钥」这种关键动作被压在 1600px 以下。标签把三件事
 * 拆开，每个标签只呈现当前这一组字段，保存栏仍然固定。
 *
 * ## 图形化的边界
 *
 * ops / static / upstream-error / auth 都用结构化字段编辑，只覆盖各自认识的键；
 * 每块都保留折叠的原生 JSON——gatex 的 schema 会加字段，前端追不上，必须留逃生口。
 * `extra_toml` 无法结构化（pingora 自己的胖配置），仍是 TOML 文本。
 */
import { useEffect, useId, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { AUTH_BASE } from '../lib/auth-core'
import { isValidJson } from '../lib/format'
import type { Gateway, GatewayPayload } from '../lib/types'
import { useToast } from './Toast'
import {
  Field,
  FormIdentity,
  FormNotice,
  FormSection,
  Modal,
  Spinner,
  Toggle,
  cx,
  useReplacementUndo,
  type FormIssue,
} from './ui'
import { JsonEditor } from '@/components/ui/JsonEditor'
import { IconRefresh } from './icons'

const OPS_TEMPLATE = `{
  "health-path": "/health",
  "metrics-path": "/metrics",
  "addrs": ["0.0.0.0:9090"]
}`

const STATIC_TEMPLATE = `{
  "root-dir": "/srv/uiam-web",
  "page-404-path": "/srv/uiam-web/404.html"
}`

const UPSTREAM_TEMPLATE = `{
  "enabled": true,
  "status": 503,
  "expose-detail": true
}`

const OPEN_API_TEMPLATE = `{
  "redis-url": "redis://redis:6379",
  "max-body-bytes": 1048576,
  "upstream-timeout-ms": 60000
}`

const EXTRA_TEMPLATE = `[pingora-conf]
threads = 8
grace-period-seconds = 5
graceful-shutdown-timeout-seconds = 30`

/** gatex `[auth]` 的 JSON 形态（字段名与 serde 的 kebab-case 一致） */
const AUTH_TEMPLATE = `{
  "require-by-default": false,
  "public-key": "",
  "aud": "admAuth",
  "redis-url": "redis://redis:6379",
  "session-idle-secs": 1800,
  "session-key-prefix": "adm:sess:active:",
  "redis-failure": "allow",
  "skip-auth-exacts": [
    "/adm/auth/login",
    "/adm/auth/public-key",
    "/adm/auth/logout"
  ],
  "skip-auth-prefixes": [],
  "token-cookie-name": "adm_auth_token",
  "allow-query-token": false,
  "csrf-trusted-origins": []
}`

type Dict = Record<string, unknown>

function parseDict(json: string): Dict {
  try {
    const value = JSON.parse(json || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : {}
  } catch {
    return {}
  }
}

/** 取字符串键；缺省/非字符串都按空处理 */
function objText(json: string, key: string): string {
  const value = parseDict(json)[key]
  return value == null ? '' : String(value)
}

function objBool(json: string, key: string, fallback = false): boolean {
  const value = parseDict(json)[key]
  return typeof value === 'boolean' ? value : fallback
}

/** 数组键：一行一个，方便编辑路径列表 */
function objLines(json: string, key: string): string {
  const value = parseDict(json)[key]
  return Array.isArray(value) ? value.map(String).join('\n') : ''
}

function parseLines(raw: string): string[] {
  return raw
    .split(/\n|,|，/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * 写回一个键：空字符串 / 空数组 = 删掉这个键，回到网关默认值。
 *
 * 不认识的键原样保留——图形面板只改自己管的字段，手工塞进来的高级字段不能被
 * 打开一次表单就擦掉。
 */
function patchObj(json: string, key: string, value: unknown): string {
  const obj = parseDict(json)
  if (value === '' || value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
    delete obj[key]
  } else {
    obj[key] = value
  }
  return Object.keys(obj).length > 0 ? JSON.stringify(obj, null, 2) : ''
}

/** 数组键允许显式写空数组：[skip-auth-exacts] 清空「默认免认证」要靠它 */
function patchList(json: string, key: string, values: string[]): string {
  const obj = parseDict(json)
  obj[key] = values
  return JSON.stringify(obj, null, 2)
}

function patchNumber(json: string, key: string, raw: string): string {
  const trimmed = raw.trim()
  return patchObj(json, key, trimmed ? Number(trimmed) : '')
}

/**
 * 列表输入：焦点在输入框里时按用户原样显示（不把逗号/换行吃掉）。
 *
 * 受控输入如果用「数组 join 出来的值」当 value，用户敲下的分隔符会在下一次渲染
 * 被规范化掉，第二个路径根本敲不进去。这里在聚焦期间保留原始文本，失焦再归一化。
 */
function ListField({
  id,
  value,
  onChange,
  placeholder,
  rows = 3,
  ariaLabel,
}: {
  id?: string
  value: string
  onChange: (raw: string) => void
  placeholder?: string
  rows?: number
  ariaLabel?: string
}) {
  const [text, setText] = useState(value)
  const editing = useRef(false)

  useEffect(() => {
    if (!editing.current) setText(value)
  }, [value])

  return (
    <textarea
      id={id}
      className="textarea mono !min-h-[64px]"
      rows={rows}
      spellCheck={false}
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onFocus={() => {
        editing.current = true
      }}
      onChange={(e) => {
        setText(e.target.value)
        onChange(e.target.value)
      }}
      onBlur={() => {
        editing.current = false
        setText(value)
      }}
    />
  )
}

/** 原生 JSON 折叠区：默认收起，用不到就不占地方 */
function RawJson({
  label,
  value,
  onChange,
  rows = 4,
  placeholder,
  templates,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  rows?: number
  placeholder?: string
  templates?: Array<{ label: string; json: string }>
}) {
  return (
    <details className="df-raw-json">
      <summary>{label} · 原生 JSON（高级）</summary>
      <div className="df-raw-json-body">
        <JsonEditor
          value={value}
          onChange={onChange}
          rows={rows}
          placeholder={placeholder}
          templates={templates}
        />
      </div>
    </details>
  )
}

interface FormState {
  code: string
  name: string
  consulKey: string
  enabled: boolean
  remark: string
  extraToml: string
  opsJson: string
  staticJson: string
  upstreamErrorJson: string
  authJson: string
  openApiJson: string
}

function toForm(gateway?: Gateway | null): FormState {
  return {
    code: gateway?.code ?? '',
    name: gateway?.name ?? '',
    consulKey: gateway?.consulKey ?? '',
    enabled: gateway?.enabled ?? true,
    remark: gateway?.remark ?? '',
    extraToml: gateway?.extraToml ?? '',
    opsJson: gateway?.opsJson ?? '',
    staticJson: gateway?.staticJson ?? '',
    upstreamErrorJson: gateway?.upstreamErrorJson ?? '',
    authJson: gateway?.authJson ?? '',
    openApiJson: gateway?.openApiJson ?? '',
  }
}

type TabKey = 'basic' | 'auth' | 'advanced'

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'basic', label: '基本信息' },
  { key: 'auth', label: '认证' },
  { key: 'advanced', label: '高级配置' },
]

/** 校验摘要里的 target → 所属标签，点错误时自动切过去 */
const FIELD_TAB: Record<string, TabKey> = {
  code: 'basic',
  name: 'basic',
  consulKey: 'basic',
  auth: 'auth',
  'auth-key': 'auth',
  'auth-aud': 'auth',
  'auth-redis': 'auth',
  'auth-idle': 'auth',
  'auth-prefix': 'auth',
  'auth-cookie': 'auth',
  'auth-failure': 'auth',
  'auth-exacts': 'auth',
  'auth-prefixes': 'auth',
  'auth-csrf': 'auth',
  'auth-query': 'auth',
  extraToml: 'advanced',
  ops: 'advanced',
  static: 'advanced',
  upstream: 'advanced',
  'open-api': 'advanced',
}

export function GatewayForm({
  open,
  gateway,
  onClose,
  onSaved,
}: {
  open: boolean
  gateway?: Gateway | null
  onClose: () => void
  onSaved: (saved: Gateway) => void
}) {
  const toast = useToast()
  // 「从 adm 拉取公钥」：adm 是唯一持私钥的一方，公钥从这里取最不容易抄错
  const [pullingKey, setPullingKey] = useState(false)
  const [form, setForm] = useState<FormState>(() => toForm(gateway))
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState<TabKey>('basic')
  const [attempted, setAttempted] = useState(false)
  const [reveal, setReveal] = useState(0)
  const sec = useId()
  const extraUndo = useReplacementUndo(form.extraToml)

  useEffect(() => {
    if (!open) return
    setForm(toForm(gateway))
    setTab('basic')
    setAttempted(false)
  }, [open, gateway])

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }))

  const missing: FormIssue[] = []
  if (!form.code.trim()) missing.push({ text: '请填写实例标识', target: 'code' })
  if (!form.name.trim()) missing.push({ text: '请填写展示名', target: 'name' })
  if (!form.consulKey.trim()) missing.push({ text: '请填写 Consul KV key', target: 'consulKey' })

  const jsonFields = [
    { key: 'ops', label: '运维端点', value: form.opsJson },
    { key: 'static', label: '静态资源', value: form.staticJson },
    { key: 'upstream', label: '上游异常', value: form.upstreamErrorJson },
    { key: 'auth', label: '认证配置', value: form.authJson },
    { key: 'open-api', label: '开放 API 全局参数', value: form.openApiJson },
  ] as const
  const jsonIssues: FormIssue[] = jsonFields
    .filter((f) => !isValidJson(f.value))
    .map((f) => ({ text: `${f.label}的 JSON 语法有误`, target: f.key }))

  const allIssues: FormIssue[] = [...jsonIssues, ...missing]
  const issues: FormIssue[] = attempted ? allIssues : jsonIssues
  const canSubmit = missing.length === 0 && jsonIssues.length === 0
  const dirty = JSON.stringify(form) !== JSON.stringify(toForm(gateway))
  const advancedFilled = [
    form.extraToml,
    form.opsJson,
    form.staticJson,
    form.upstreamErrorJson,
    form.openApiJson,
  ].filter((v) => v.trim()).length

  const publicKey = objText(form.authJson, 'public-key')
  const authConfigured = Boolean(form.authJson.trim())
  const authNeedsKey = objBool(form.authJson, 'require-by-default') && !publicKey

  async function pullPublicKey() {
    if (pullingKey) return
    setPullingKey(true)
    try {
      // 同站同源，Cookie 自动带上；公钥接口本身不需要登录
      const response = await fetch(`${AUTH_BASE}/auth/public-key`, { credentials: 'include' })
      const body = (await response.json()) as {
        result?: number
        msg?: string
        extra?: { publicKey?: string; source?: string }
      }
      const key = body?.extra?.publicKey?.trim()
      if (!key) throw new Error(body?.msg || `HTTP ${response.status}，adm 没有返回公钥`)
      set('authJson', patchObj(form.authJson, 'public-key', key))
      toast.success(`已填入 adm 当前公钥${body.extra?.source ? `（${body.extra.source}）` : ''}`)
    } catch (error) {
      toast.error(`拉取公钥失败：${(error as Error).message}`)
    } finally {
      setPullingKey(false)
    }
  }

  const submit = async () => {
    if (saving) return
    if (!canSubmit) {
      setAttempted(true)
      setReveal((n) => n + 1)
      const first = allIssues[0]
      const target = first && typeof first !== 'string' ? first.target : undefined
      if (target) setTab(FIELD_TAB[target] ?? 'basic')
      return
    }
    const payload: GatewayPayload = {
      id: gateway?.id,
      code: form.code.trim(),
      name: form.name.trim(),
      consulKey: form.consulKey.trim(),
      enabled: form.enabled,
      remark: form.remark.trim() || null,
      extraToml: form.extraToml.trim() || null,
      opsJson: form.opsJson.trim() || null,
      staticJson: form.staticJson.trim() || null,
      upstreamErrorJson: form.upstreamErrorJson.trim() || null,
      authJson: form.authJson.trim() || null,
      openApiJson: form.openApiJson.trim() || null,
    }
    setSaving(true)
    try {
      const saved = gateway ? await api.gateway.update(payload) : await api.gateway.add(payload)
      toast.success(gateway ? `已保存「${payload.name}」` : `已创建「${payload.name}」`)
      onSaved(saved)
      onClose()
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
      width={760}
      title={gateway ? `编辑「${gateway.name}」` : '新建网关实例'}
      description="一个实例对应配置中心里的一项配置，发布时把整份配置写入该项。"
      dirty={dirty}
      busy={saving}
      onSubmit={submit}
      revealIssues={reveal}
      issues={issues}
      progress={!attempted && missing.length > 0 ? `必填 3 项 · 还差 ${missing.length} 项` : undefined}
      footerNote="改动只落在库里，重新发布后才影响线上"
      footer={({ requestClose, busy }) => (
        <>
          <button className="btn" onClick={requestClose} disabled={busy}>
            取消
          </button>
          <button
            className={cx('btn btn-primary', !canSubmit && 'is-unready')}
            onClick={submit}
            aria-disabled={!canSubmit}
          >
            {saving ? (
              <>
                <Spinner size={12} /> 保存中…
              </>
            ) : gateway ? (
              '保存'
            ) : (
              '创建'
            )}
          </button>
        </>
      )}
    >
      <FormIdentity
        kind="网关实例"
        name={gateway?.name ?? '尚未命名'}
        meta={gateway ? `${gateway.code} · ${gateway.consulKey}` : '新建后会自动选中这个实例'}
      />

      <div className="seg route-form-tabs" role="tablist" aria-label="网关配置分组">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={cx('seg-item', tab === t.key && 'on')}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            {t.key === 'auth' && authConfigured && <span className="n">已配置</span>}
            {t.key === 'advanced' && advancedFilled > 0 && <span className="n">{advancedFilled}</span>}
          </button>
        ))}
      </div>

      {tab === 'basic' && (
        <>
          <FormNotice tone="warn">
            KV key 只填 data_id（如 gatex-rs-svr01.toml）。写成 dev/… 会被服务端再补一次前缀，
            结果是「发布成功、网关读不到」。
          </FormNotice>

          <FormSection
            id={`${sec}-basic`}
            title="基本信息"
            description="标识与写入位置，决定这份配置能被哪个网关读到。"
          >
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field label="实例标识" required name="code" hint="如 svr01、svr00；与注册中心里的服务名一致">
                <input
                  className="input"
                  value={form.code}
                  onChange={(e) => set('code', e.target.value)}
                  placeholder="svr01"
                  autoFocus
                />
              </Field>
              <Field label="展示名" required name="name" hint="只影响界面显示">
                <input
                  className="input"
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  placeholder="主网关"
                />
              </Field>
              <Field
                className="sm:col-span-2"
                label="Consul KV key"
                required
                name="consulKey"
                hint={
                  <>
                    环境前缀由服务端 <span className="mono">[consul] key-prefix</span> 自动补上，不要手写{' '}
                    <span className="mono">dev/</span>。
                  </>
                }
              >
                <input
                  className="input mono"
                  value={form.consulKey}
                  onChange={(e) => set('consulKey', e.target.value)}
                  placeholder="gatex-rs-svr01.toml"
                />
              </Field>
            </div>
          </FormSection>

          <FormSection title="状态与备注" description="状态决定这个实例是否参与发布；备注只做说明。">
            <div className="grid gap-3.5">
              <div className="df-switch-row">
                <div>
                  <p className="text-[13px] font-medium text-ink">启用</p>
                  <p className="hint">停用的实例不参与发布；已有发布记录不受影响</p>
                </div>
                <Toggle checked={form.enabled} onChange={(v) => set('enabled', v)} />
              </div>
              <Field label="备注" name="remark">
                <input
                  className="input"
                  value={form.remark}
                  onChange={(e) => set('remark', e.target.value)}
                  placeholder="可选，比如这组实例由谁维护"
                />
              </Field>
            </div>
          </FormSection>
        </>
      )}

      {tab === 'auth' && (
        <div className="grid gap-4">
          {authNeedsKey ? (
            <FormNotice tone="danger">
              实例默认要求认证，但「验签公钥」还是空的。这样发布会被直接拒绝：
              网关没有公钥就只能对要求认证的请求返回 503。
            </FormNotice>
          ) : (
            <FormNotice>
              认证是可选段：<span className="mono">auth_json</span> 留空表示不写{' '}
              <span className="mono">[auth]</span>，实例默认不鉴权。路由可以逐条选择
              「需要认证 / 不认证 / 随实例默认」；只要有路由要求认证，就必须配公钥。
            </FormNotice>
          )}

          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field
              group
              label="默认要求认证"
              name="auth-require"
              hint="路由没写 auth 时的默认值；生产建议逐条选，别靠这个兜底"
            >
              <Toggle
                checked={objBool(form.authJson, 'require-by-default')}
                onChange={(v) => set('authJson', patchObj(form.authJson, 'require-by-default', v))}
              />
            </Field>
            <Field
              label="Redis 故障时"
              name="auth-failure"
              hint="allow=降级放行；deny=连不上 Redis 就全站 401"
            >
              <select
                className="select"
                value={objText(form.authJson, 'redis-failure') || 'allow'}
                onChange={(e) => set('authJson', patchObj(form.authJson, 'redis-failure', e.target.value))}
              >
                <option value="allow">allow（放行）</option>
                <option value="deny">deny（拒绝）</option>
              </select>
            </Field>
          </div>

          <Field
            htmlFor="auth-key"
            label="验签公钥（SPKI PEM）"
            name="auth-key"
            hint="从 adm 直接拉取最稳妥；留空则要求认证的路由上线后 503 auth_not_configured"
          >
            <textarea
              id="auth-key"
              className="textarea mono"
              rows={5}
              spellCheck={false}
              value={publicKey}
              placeholder="-----BEGIN PUBLIC KEY-----"
              onChange={(e) => set('authJson', patchObj(form.authJson, 'public-key', e.target.value))}
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-sm"
                aria-busy={pullingKey}
                disabled={pullingKey}
                onClick={() => void pullPublicKey()}
              >
                <IconRefresh size={12} className={pullingKey ? 'animate-spin' : ''} />
                {pullingKey ? '拉取中…' : '从 adm 拉取公钥'}
              </button>
              {publicKey && (
                <span className="text-[11px] text-ink-mute">
                  已配置 · {publicKey.length} 字符
                </span>
              )}
            </div>
          </Field>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="audience" name="auth-aud" hint="必须与 adm_option.jwt_aud 一致">
              <input
                className="input"
                value={objText(form.authJson, 'aud')}
                placeholder="admAuth"
                onChange={(e) => set('authJson', patchObj(form.authJson, 'aud', e.target.value))}
              />
            </Field>
            <Field label="Redis 地址" name="auth-redis" hint="与 adm 的 [redis] url 指向同一个库">
              <input
                className="input mono"
                value={objText(form.authJson, 'redis-url')}
                placeholder="redis://redis:6379"
                onChange={(e) => set('authJson', patchObj(form.authJson, 'redis-url', e.target.value))}
              />
            </Field>
            <Field label="会话空闲秒数" name="auth-idle" hint="每请求 EXPIRE 续期；adm 侧不再配置这个值">
              <input
                className="input"
                type="number"
                min={1}
                value={objText(form.authJson, 'session-idle-secs')}
                placeholder="1800"
                onChange={(e) =>
                  set('authJson', patchNumber(form.authJson, 'session-idle-secs', e.target.value))
                }
              />
            </Field>
            <Field label="会话键前缀" name="auth-prefix" hint="与 adm 代码常量一致">
              <input
                className="input mono"
                value={objText(form.authJson, 'session-key-prefix')}
                placeholder="adm:sess:active:"
                onChange={(e) =>
                  set('authJson', patchObj(form.authJson, 'session-key-prefix', e.target.value))
                }
              />
            </Field>
            <Field label="Cookie 名" name="auth-cookie" hint="Web 端会话 Cookie；留空关闭 Cookie 通道">
              <input
                className="input mono"
                value={objText(form.authJson, 'token-cookie-name')}
                placeholder="adm_auth_token"
                onChange={(e) =>
                  set('authJson', patchObj(form.authJson, 'token-cookie-name', e.target.value))
                }
              />
            </Field>
            <Field
              group
              label="允许 query 令牌"
              name="auth-query"
              hint="给 img / 下载 / WebSocket 兜底；令牌会留在历史与代理日志里"
            >
              <Toggle
                checked={objBool(form.authJson, 'allow-query-token')}
                onChange={(v) => set('authJson', patchObj(form.authJson, 'allow-query-token', v))}
              />
            </Field>
          </div>

          <Field
            label="免认证路径（精确）"
            name="auth-exacts"
            hint="一行一个。默认含登录、取公钥、登出三条；清空列表会写成空数组，等于关掉默认"
          >
            <ListField
              value={objLines(form.authJson, 'skip-auth-exacts')}
              onChange={(raw) => set('authJson', patchList(form.authJson, 'skip-auth-exacts', parseLines(raw)))}
              placeholder={'/adm/auth/login\n/adm/auth/public-key\n/adm/auth/logout'}
              ariaLabel="免认证路径（精确）"
            />
          </Field>

          <Field
            label="免认证路径前缀"
            name="auth-prefixes"
            hint="一行一个，按路径段边界匹配；静态站一般不用写"
          >
            <ListField
              value={objLines(form.authJson, 'skip-auth-prefixes')}
              onChange={(raw) => set('authJson', patchList(form.authJson, 'skip-auth-prefixes', parseLines(raw)))}
              placeholder="/health"
              ariaLabel="免认证路径前缀"
            />
          </Field>

          <Field
            label="Cookie 通道信任源"
            name="auth-csrf"
            hint="一行一个 Origin，如 https://cdn.example.com；页面与接口跨 host 时才需要"
          >
            <ListField
              value={objLines(form.authJson, 'csrf-trusted-origins')}
              onChange={(raw) => set('authJson', patchList(form.authJson, 'csrf-trusted-origins', parseLines(raw)))}
              placeholder="https://cdn.example.com"
              ariaLabel="Cookie 通道信任源"
            />
          </Field>

          <RawJson
            label="完整认证 JSON"
            value={form.authJson}
            onChange={(v) => set('authJson', v)}
            rows={8}
            placeholder={AUTH_TEMPLATE}
            templates={[{ label: '认证默认模板', json: AUTH_TEMPLATE }]}
          />
        </div>
      )}

      {tab === 'advanced' && (
        <div className="grid gap-4">
          <FormNotice>
            下面都是可选段：留空即使用网关默认值。结构化字段只管自己认识的键，
            不认识的键会原样保留在原生 JSON 里。
          </FormNotice>

          <FormSection
            title="额外 TOML（extra_toml）"
            description="pingora-conf 等无法结构化的部分；渲染时只补缺失的顶层段，已存在的段不覆盖。"
          >
            <Field label="TOML 文本" name="extraToml">
              <textarea
                className="textarea"
                rows={6}
                spellCheck={false}
                value={form.extraToml}
                onChange={(e) => set('extraToml', e.target.value)}
                placeholder={EXTRA_TEMPLATE}
              />
            </Field>
            <div className="df-field-tools">
              <button
                type="button"
                onClick={() => extraUndo.apply(EXTRA_TEMPLATE, 'pingora-conf 示例', (v) => set('extraToml', v))}
              >
                填入示例
              </button>
              {extraUndo.replaced && (
                <div className="df-undo" role="status">
                  <span>已填入「{extraUndo.replaced.label}」</span>
                  <button type="button" onClick={() => extraUndo.undo((v) => set('extraToml', v))}>
                    撤销
                  </button>
                </div>
              )}
            </div>
          </FormSection>

          <FormSection
            title="运维端点（ops_json）"
            description="配置后在路由匹配之前短路；配了独立地址时只在这些地址上响应。"
          >
            <div className="grid gap-3.5">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <Field label="健康检查路径" name="ops-health" hint="留空不启用；如 /health">
                  <input
                    className="input mono"
                    value={objText(form.opsJson, 'health-path')}
                    placeholder="/health"
                    onChange={(e) => set('opsJson', patchObj(form.opsJson, 'health-path', e.target.value))}
                  />
                </Field>
                <Field label="指标路径" name="ops-metrics" hint="Prometheus 指标，建议只在内网暴露">
                  <input
                    className="input mono"
                    value={objText(form.opsJson, 'metrics-path')}
                    placeholder="/metrics"
                    onChange={(e) => set('opsJson', patchObj(form.opsJson, 'metrics-path', e.target.value))}
                  />
                </Field>
              </div>
              <Field
                label="独立监听地址（addrs）"
                name="ops-addrs"
                hint="一行一个，如 0.0.0.0:9090；留空表示跟随业务监听器"
              >
                <ListField
                  value={objLines(form.opsJson, 'addrs')}
                  onChange={(raw) => set('opsJson', patchList(form.opsJson, 'addrs', parseLines(raw)))}
                  placeholder="0.0.0.0:9090"
                  ariaLabel="运维端点监听地址"
                />
              </Field>
              <RawJson
                label="运维端点"
                value={form.opsJson}
                onChange={(v) => set('opsJson', v)}
                rows={5}
                placeholder={OPS_TEMPLATE}
                templates={[{ label: '标准三件套', json: OPS_TEMPLATE }]}
              />
            </div>
          </FormSection>

          <FormSection
            title="静态资源（static_json）"
            description="给 Static 目标提供根目录与 404 页面；路径必须已存在于网关节点。"
          >
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field label="根目录（root-dir）" name="static-root" hint="容器内绝对路径，如 /srv/uiam-web">
                <input
                  className="input mono"
                  value={objText(form.staticJson, 'root-dir')}
                  placeholder="/srv/uiam-web"
                  onChange={(e) => set('staticJson', patchObj(form.staticJson, 'root-dir', e.target.value))}
                />
              </Field>
              <Field label="404 页面（page-404-path）" name="static-404" hint="可以是文件，也可以是目录下的 404.html">
                <input
                  className="input mono"
                  value={objText(form.staticJson, 'page-404-path')}
                  placeholder="/srv/uiam-web/404.html"
                  onChange={(e) =>
                    set('staticJson', patchObj(form.staticJson, 'page-404-path', e.target.value))
                  }
                />
              </Field>
            </div>
            <RawJson
              label="静态资源"
              value={form.staticJson}
              onChange={(v) => set('staticJson', v)}
              rows={4}
              placeholder={STATIC_TEMPLATE}
              templates={[{ label: 'SPA 站点', json: STATIC_TEMPLATE }]}
            />
          </FormSection>

          <FormSection
            title="开放 API 全局参数（open_api_json）"
            description="只配置 Redis、请求体上限与上游超时；接入授权和限流规则在网关配置的「开放 API」视图维护，不要把 credentials / flow-rules 写进这里。"
          >
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field label="限流 Redis 地址" name="openapi-redis" hint="留空则复用认证配置的 redis-url；启用限流规则时必须有可用地址">
                <input
                  className="input mono"
                  value={objText(form.openApiJson, 'redis-url')}
                  placeholder="redis://redis:6379"
                  onChange={(e) => set('openApiJson', patchObj(form.openApiJson, 'redis-url', e.target.value))}
                />
              </Field>
              <Field label="上游超时（毫秒）" name="openapi-timeout" hint="默认 60000；超时后按旧 Vro 错误信封返回">
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={objText(form.openApiJson, 'upstream-timeout-ms')}
                  placeholder="60000"
                  onChange={(e) => set('openApiJson', patchNumber(form.openApiJson, 'upstream-timeout-ms', e.target.value))}
                />
              </Field>
              <Field label="请求/响应体上限（字节）" name="openapi-body" hint="默认 1048576（1 MiB）；开放 API 会完整缓冲报文">
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={objText(form.openApiJson, 'max-body-bytes')}
                  placeholder="1048576"
                  onChange={(e) => set('openApiJson', patchNumber(form.openApiJson, 'max-body-bytes', e.target.value))}
                />
              </Field>
            </div>
            <RawJson
              label="完整开放 API 全局参数 JSON"
              value={form.openApiJson}
              onChange={(v) => set('openApiJson', v)}
              rows={5}
              placeholder={OPEN_API_TEMPLATE}
              templates={[{ label: '全局参数默认模板', json: OPEN_API_TEMPLATE }]}
            />
          </FormSection>

          <FormSection
            title="上游异常（upstream_error_json）"
            description="连不到目标服务时的响应；对公网建议关掉详情，避免暴露内部地址。"
          >
            <div className="grid gap-3.5">
              <div className="df-switch-row">
                <div>
                  <p className="text-[13px] font-medium text-ink">启用改写</p>
                  <p className="hint">关掉完全沿用 pingora 默认：502 + 空响应体</p>
                </div>
                <Toggle
                  checked={objBool(form.upstreamErrorJson, 'enabled', true)}
                  onChange={(v) => set('upstreamErrorJson', patchObj(form.upstreamErrorJson, 'enabled', v))}
                />
              </div>
              <div className="grid gap-3.5 sm:grid-cols-2">
                <Field label="响应状态码" name="upstream-status" hint="只允许 400–599；非法值网关会回退 503">
                  <input
                    className="input"
                    type="number"
                    min={400}
                    max={599}
                    value={objText(form.upstreamErrorJson, 'status')}
                    placeholder="503"
                    onChange={(e) =>
                      set(
                        'upstreamErrorJson',
                        patchNumber(form.upstreamErrorJson, 'status', e.target.value),
                      )
                    }
                  />
                </Field>
                <Field
                  group
                  label="返回错误详情"
                  name="upstream-detail"
                  hint="错误类型、原始错误、上游地址与请求路径"
                >
                  <Toggle
                    checked={objBool(form.upstreamErrorJson, 'expose-detail', true)}
                    onChange={(v) =>
                      set('upstreamErrorJson', patchObj(form.upstreamErrorJson, 'expose-detail', v))
                    }
                  />
                </Field>
              </div>
              <RawJson
                label="上游异常"
                value={form.upstreamErrorJson}
                onChange={(v) => set('upstreamErrorJson', v)}
                rows={5}
                placeholder={UPSTREAM_TEMPLATE}
                templates={[{ label: '默认策略', json: UPSTREAM_TEMPLATE }]}
              />
            </div>
          </FormSection>
        </div>
      )}
    </Modal>
  )
}
