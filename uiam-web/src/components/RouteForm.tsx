/**
 * 路由表单（新建 / 编辑），从 RoutesTab 里抽出来给拓扑图复用。
 *
 * `matcher_json` / `to_json` 是 gatex 的配置类型：schema 会加字段，前端的图形面板
 * 永远追不上。所以「图形化」做成快捷方式而非替代品——常用字段点选即填，
 * 每一项都保留折叠的原生 JSON 逃生口，图形面板只覆盖自己管理的键、不动未知字段。
 *
 * 弹框里的内容按四个 tab 分组：基础 / 匹配 / 转发 / 高级（日志+过滤器+超时+限流），
 * 避免一屏堆满四个 JSON 编辑区。校验摘要点哪条就跳到对应 tab，
 * 保存按钮固定在弹框底部，不随内容滚动。
 */
import { useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { describeAddrs, isValidJson } from '../lib/format'
import { asRoutePayload } from '../lib/payload'
import type { Listener, Route, RoutePayload } from '../lib/types'
import { useToast } from './Toast'
import {
  Field,
  FormIdentity,
  FormNotice,
  Modal,
  Spinner,
  cx,
  type FormIssue,
} from './ui'
import {
  FiltersEditor,
  LimitEditor,
  LogEditor,
  MatcherEditor,
  TimeoutEditor,
  ToEditor,
} from './RouteConfigEditors'

const FILTER_TEMPLATES = [
  { label: '重定向', json: '{"redirect":{"location-prefix":"/kibana"}}' },
  { label: 'HTML base', json: '{"html-base":"/spa-svr/"}' },
  { label: 'HTML 替换', json: '{"html-replace":["/v1/:/consul/v1/"]}' },
  {
    label: '登录签名（写 body）',
    json: '{"login-sign":{"path":"POST:^/api/login$","destinations":["body-extra"],"private-key-path":"/usr/local/myapp/jwt-es512.pem","issuer":"zbz"}}',
  },
  {
    label: '登录签名（header+cookie+body）',
    json: '{"login-sign":{"path":"POST:^/api/login$","destinations":["header","cookie","body-extra"],"private-key-path":"/usr/local/myapp/jwt-es512.pem","issuer":"zbz"}}',
  },
]

type TabKey = 'basic' | 'matcher' | 'to' | 'advanced'
const TABS: { key: TabKey; label: string }[] = [
  { key: 'basic', label: '基础' },
  { key: 'matcher', label: '匹配' },
  { key: 'to', label: '转发' },
  { key: 'advanced', label: '高级' },
]
/** 校验摘要里的 target → 所属 tab，点错误时自动切过去 */
const FIELD_TAB: Record<string, TabKey> = {
  name: 'basic',
  listenerId: 'basic',
  matcher: 'matcher',
  to: 'to',
  log: 'advanced',
  filters: 'advanced',
  timeout: 'advanced',
  limit: 'advanced',
}

interface FormState {
  listenerId: string
  name: string
  matcherJson: string
  toJson: string
  logJson: string
  filtersJson: string
  timeoutJson: string
  limitJson: string
  auth: boolean | null
}

/**
 * 空串、`{}`、`null` 都算「没配」。
 *
 * 渲染层会把 `Some(全空的超时)` 写成一个空段，读回来虽然等价，但发布出去的
 * TOML 里白多一行，diff 和摘要都会变——所以在这里就归一成 null。
 */
function jsonOrNull(text: string): string | null {
  const raw = text.trim()
  return raw === '' || raw === '{}' || raw === 'null' ? null : raw
}

function defaultForm(listenerId: string): FormState {
  return {
    listenerId,
    name: '',
    matcherJson: '{"type":"Prefix","urn":["/api"]}',
    toJson: '{"type":"LoadBalancer","name":"","preserve-host":true}',
    logJson: '',
    filtersJson: '',
    timeoutJson: '',
    limitJson: '',
    auth: null,
  }
}

export function RouteForm({
  open,
  listeners,
  route,
  presetListenerId,
  balancers = [],
  onClose,
  onSaved,
}: {
  open: boolean
  listeners: Listener[]
  /** 为空表示新建 */
  route?: Route | null
  /** 新建时默认挂到哪个监听器（从拓扑图的泳道里点「+ 路由」进来） */
  presetListenerId?: string
  /** 已配置的负载均衡器名称，供转发目标下拉选择 */
  balancers?: { name: string }[]
  onClose: () => void
  onSaved: (saved: Route) => void
}) {
  const toast = useToast()
  const [form, setForm] = useState<FormState>(() => defaultForm(''))
  const [baseline, setBaseline] = useState<FormState>(() => defaultForm(''))
  const [saving, setSaving] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [reveal, setReveal] = useState(0)
  const [tab, setTab] = useState<TabKey>('basic')

  useEffect(() => {
    if (!open) return
    const next = route
      ? {
          listenerId: route.listenerId,
          name: route.name,
          matcherJson: route.matcherJson,
          toJson: route.toJson,
          logJson: route.logJson ?? '',
          filtersJson: route.filtersJson ?? '',
          timeoutJson: route.timeoutJson ?? '',
          limitJson: route.limitJson ?? '',
          auth: route.auth,
        }
      : defaultForm(presetListenerId ?? listeners[0]?.id ?? '')
    setForm(next)
    setBaseline(next)
    setAttempted(false)
    setTab('basic')
  }, [open, route, presetListenerId, listeners])

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }))

  const noListener = listeners.length === 0
  const missing: FormIssue[] = form.name.trim()
    ? []
    : [{ text: '请填写路由名称', target: 'name' }]
  const jsonFields = [
    { key: 'matcher', label: '匹配条件', value: form.matcherJson },
    { key: 'to', label: '转发目标', value: form.toJson },
    { key: 'log', label: '日志配置', value: form.logJson },
    { key: 'filters', label: '响应过滤器', value: form.filtersJson },
    { key: 'timeout', label: '上游超时', value: form.timeoutJson },
    { key: 'limit', label: '限流', value: form.limitJson },
  ] as const
  const jsonIssues: FormIssue[] = jsonFields
    .filter((f) => f.value.trim() && !isValidJson(f.value))
    .map((f) => ({ text: `${f.label}的 JSON 语法有误`, target: f.key }))

  const issues: FormIssue[] = [
    ...jsonIssues,
    ...(attempted ? missing : []),
    ...(noListener ? [{ text: '这个实例还没有监听器，先建一个再挂路由' }] : []),
  ]
  const canSubmit = missing.length === 0 && jsonIssues.length === 0 && !noListener
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)
  const listener = listeners.find((l) => l.id === (route?.listenerId ?? form.listenerId))
  const listenerLabel = listener
    ? `${listener.kind === 1 ? 'HTTP' : 'TCP'} · ${describeAddrs(listener.addrsJson).join(',') || listener.id}`
    : '未选择监听器'

  const save = async () => {
    if (saving) return
    if (!canSubmit) {
      setAttempted(true)
      setReveal((n) => n + 1)
      const first = issues[0]
      const target = typeof first === 'string' ? undefined : first?.target
      if (target) setTab(FIELD_TAB[target] ?? 'basic')
      return
    }
    // 编辑走 asRoutePayload 铺底：enabled 这类表单里没有的字段原样带回去。
    // sortNo 不在这里提交——服务端按监听器分组自动维护。
    const payload: RoutePayload = route
      ? {
          ...asRoutePayload(route),
          listenerId: form.listenerId,
          name: form.name.trim(),
          matcherJson: form.matcherJson,
          toJson: form.toJson,
          logJson: form.logJson.trim() || null,
          filtersJson: form.filtersJson.trim() || null,
          timeoutJson: jsonOrNull(form.timeoutJson),
          limitJson: jsonOrNull(form.limitJson),
          auth: form.auth,
        }
      : {
          listenerId: form.listenerId,
          name: form.name.trim(),
          matcherJson: form.matcherJson,
          toJson: form.toJson,
          logJson: form.logJson.trim() || null,
          filtersJson: form.filtersJson.trim() || null,
          timeoutJson: jsonOrNull(form.timeoutJson),
          limitJson: jsonOrNull(form.limitJson),
          auth: form.auth,
          enabled: true,
        }
    setSaving(true)
    try {
      const saved = route ? await api.route.update(payload) : await api.route.add(payload)
      toast.success(route ? '路由已保存' : '路由已创建')
      onClose()
      onSaved(saved)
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
      width={820}
      title={route ? `编辑路由「${route.name}」` : '新建路由'}
      description="按顺序匹配，命中即停；顺序由服务端自动维护，拖动卡片可调整。"
      dirty={dirty}
      busy={saving}
      onSubmit={save}
      revealIssues={reveal}
      issues={issues}
      progress={!attempted && missing.length > 0 ? '必填 1 项 · 还差 1 项' : undefined}
      footerNote="改动只落在库里，重新发布后才影响线上"
      footer={({ requestClose, busy }) => (
        <>
          <button className="btn" onClick={requestClose} disabled={busy}>
            取消
          </button>
          <button
            className={cx('btn btn-primary', !canSubmit && 'is-unready')}
            onClick={save}
            aria-disabled={!canSubmit}
          >
            {saving ? (
              <>
                <Spinner size={12} /> 保存中…
              </>
            ) : (
              '保存'
            )}
          </button>
        </>
      )}
    >
      <FormIdentity kind="路由" name={(route?.name ?? form.name) || '尚未命名'} meta={listenerLabel} />

      <div className="seg route-form-tabs" role="tablist" aria-label="路由配置分组">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={cx('seg-item', tab === t.key && 'on')}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'basic' && (
        <div className="grid gap-3.5">
          <Field
            label="名称"
            required
            name="name"
            error={attempted && !form.name.trim() ? '给这条路由起个能认出来的名字' : undefined}
          >
            <input
              className="input"
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="管理后台接口"
              autoFocus
            />
          </Field>
          <Field label="所属监听器" name="listenerId">
            <select
              className="select"
              value={form.listenerId}
              onChange={(e) => set('listenerId', e.target.value)}
            >
              {listeners.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.kind === 1 ? 'HTTP' : 'TCP'} · {describeAddrs(l.addrsJson).join(',') || l.id}
                </option>
              ))}
            </select>
          </Field>
          <FormNotice>
            同一监听器内按顺序匹配，命中即停；调整顺序用卡片上的上移/下移或拖拽，不用填数字。
            启停也在卡片的右上角。
          </FormNotice>
          <Field label="认证" name="auth">
            <select
              className="select"
              value={form.auth === null ? 'inherit' : form.auth ? 'on' : 'off'}
              onChange={(e) =>
                set('auth', e.target.value === 'inherit' ? null : e.target.value === 'on')
              }
            >
              <option value="inherit">随实例默认</option>
              <option value="on">需要认证</option>
              <option value="off">不认证</option>
            </select>
          </Field>
          {form.auth !== null && (
            <FormNotice>
              {form.auth
                ? '这条路由要求 Bearer 令牌，验签通过才转发并注入 X-User-Id。登录、探活这类入口仍会被网关的全局白名单放行；实例没配公钥时会返回 503。'
                : '显式不认证：即使实例默认要求认证，这条路由也直接转发、不验签（登录页、静态站就是这样）。'}
            </FormNotice>
          )}
          {noListener && (
            <FormNotice tone="warn">
              这个实例还没有监听器。路由必须挂在监听器下，先关掉这个弹框建一个监听器。
            </FormNotice>
          )}
        </div>
      )}

      {tab === 'matcher' && (
        <MatcherEditor value={form.matcherJson} onChange={(v) => set('matcherJson', v)} />
      )}

      {tab === 'to' && (
        <ToEditor
          value={form.toJson}
          onChange={(v) => set('toJson', v)}
          balancerNames={balancers.map((b) => b.name)}
        />
      )}

      {tab === 'advanced' && (
        <div className="grid gap-4">
          <section className="df-sec">
            <h3 className="df-sec-t">日志（可选）</h3>
            <p className="df-sec-d">留空表示用默认（不额外记录）。</p>
            <LogEditor value={form.logJson} onChange={(v) => set('logJson', v)} />
          </section>
          <section className="df-sec">
            <h3 className="df-sec-t">响应过滤器（可选）</h3>
            <p className="df-sec-d">
              留空不过滤。登录签名写 header/cookie 时，命中路径由网关自己转发一次；私钥推荐写容器内 PEM 路径。
            </p>
            <FiltersEditor
              value={form.filtersJson}
              onChange={(v) => set('filtersJson', v)}
              templates={FILTER_TEMPLATES}
            />
          </section>
          <section className="df-sec">
            <h3 className="df-sec-t">上游超时（可选）</h3>
            <p className="df-sec-d">
              只覆盖需要改的那一项，其余继承全局默认值。慢接口（导出、报表、长轮询）单独放宽，
              别为了它把全局超时调松——那会让僵死的上游把连接池占满。
            </p>
            <TimeoutEditor value={form.timeoutJson} onChange={(v) => set('timeoutJson', v)} />
          </section>
          <section className="df-sec">
            <h3 className="df-sec-t">限流（可选）</h3>
            <p className="df-sec-d">
              令牌桶在网关进程内，所以是每副本限流：三个副本各放行 qps，合计约 3 × qps。
              被拦的请求拿到 429 和 Retry-After。
            </p>
            <LimitEditor value={form.limitJson} onChange={(v) => set('limitJson', v)} />
          </section>
        </div>
      )}
    </Modal>
  )
}
