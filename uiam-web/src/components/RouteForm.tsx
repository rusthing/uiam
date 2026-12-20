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
import { describeAddrs } from '@/lib/config-format'
import { isValidJson } from '@/lib/json'
import { asRoutePayload, isValidAppCode, normalizeAppCode } from '../lib/payload'
import type { Listener, Route, RoutePayload } from '../lib/types'
import { useToast } from './Toast'
import {
  Field,
  FormIdentity,
  FormNotice,
  Modal,
  Spinner,
  Toggle,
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
  api: 'advanced',
  appCode: 'advanced',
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
  apiEnabled: boolean
  destMethod: string
  destUri: string
  isBody: boolean
  scriptType: string
  scriptText: string
  appCode: string
  identityMode: string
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
    apiEnabled: false,
    destMethod: 'POST',
    destUri: '',
    isBody: true,
    scriptType: '',
    scriptText: '',
    appCode: '',
    identityMode: '',
    auth: null,
  }
}

function readApiFields(apiJson?: string | null) {
  if (!apiJson) return null
  try {
    const value = JSON.parse(apiJson) as Record<string, unknown>
    return {
      destMethod: typeof value['dest-method'] === 'string' ? String(value['dest-method']) : 'POST',
      destUri: typeof value['dest-uri'] === 'string' ? String(value['dest-uri']) : '',
      isBody: value['is-body'] !== false,
      scriptType: typeof value['script-type'] === 'string' ? String(value['script-type']) : '',
      scriptText: typeof value['script-text'] === 'string' ? String(value['script-text']) : '',
    }
  } catch {
    return null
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
    const api = readApiFields(route?.apiJson)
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
          apiEnabled: Boolean(route.apiJson?.trim()),
          destMethod: api?.destMethod ?? 'POST',
          destUri: api?.destUri ?? '',
          isBody: api?.isBody ?? true,
          scriptType: api?.scriptType ?? '',
          scriptText: api?.scriptText ?? '',
          appCode: route.appCode ?? '',
          identityMode: route.identityMode ?? '',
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
  const missing: FormIssue[] = [
    ...(form.name.trim() ? [] : [{ text: '请填写路由名称', target: 'name' }]),
    // 可选认证自带兜底身份，与「需要认证」放在一起语义矛盾；
    // 提交前拦住，别等渲染层报错才发现。
    ...(form.identityMode === 'optional' && form.auth !== null
      ? [{ text: '可选认证不能同时要求认证，请把「认证」改回随实例默认', target: 'identityMode' }]
      : []),
  ]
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

  const destUri = form.destUri.trim()
  const apiMissing = form.apiEnabled &&
    (!destUri.startsWith('/') || destUri.startsWith('//'))
    ? [{ text: '开放 API 上游路径必须是以单个 / 开头的精确路径', target: 'api' }]
    : []
  const appCode = normalizeAppCode(form.appCode)
  const appCodeFormatInvalid = !isValidAppCode(appCode)
  const selectedListener = listeners.find((item) => item.id === form.listenerId)
  const appCodeOnTcp = appCode !== null && selectedListener?.kind !== 1
  const appCodeIssue = appCodeFormatInvalid
    ? '应用编码只能包含小写字母、数字和连字符，长度为 1~50'
    : appCodeOnTcp
      ? 'TCP 路由不支持桌面应用认证绑定，请清空应用编码'
      : null
  const appCodeIssues: FormIssue[] = appCodeIssue
    ? [{ text: appCodeIssue, target: 'appCode' }]
    : []
  const issues: FormIssue[] = [
    ...jsonIssues,
    ...appCodeIssues,
    ...(attempted ? [...missing, ...apiMissing] : []),
    ...(noListener ? [{ text: '这个实例还没有监听器，先建一个再挂路由' }] : []),
  ]
  const canSubmit = missing.length === 0 && jsonIssues.length === 0 && apiMissing.length === 0 && appCodeIssues.length === 0 && !noListener
  const apiJson = form.apiEnabled
    ? JSON.stringify({
        'dest-method': form.destMethod,
        'dest-uri': destUri,
        'is-body': form.isBody,
        ...(form.scriptType.trim() ? { 'script-type': form.scriptType.trim() } : {}),
        ...(form.scriptText.trim() ? { 'script-text': form.scriptText } : {}),
      })
    : null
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
          apiJson,
          appCode,
          identityMode: form.identityMode || null,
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
          apiJson,
          appCode,
          identityMode: form.identityMode || null,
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
          <Field label="身份模式" name="identityMode">
            <select
              className="select"
              value={form.identityMode}
              onChange={(e) => {
                const value = e.target.value
                set('identityMode', value)
                // 可选认证与「需要认证」互斥：选了可选认证就把认证态归回随实例默认，
                // 否则提交时会被渲染层以「要求认证的路由不能开兜底」拒绝。
                if (value === 'optional' && form.auth !== null) set('auth', null)
              }}
            >
              <option value="">随实例默认</option>
              <option value="passthrough">透传客户端头（Java 旧应用）</option>
              <option value="optional">可选认证（Rust 新应用）</option>
            </select>
          </Field>
          {form.identityMode === 'optional' ? (
            <FormNotice>
              先剥掉客户端自带的 <span className="mono">X-User-Id</span>，再尝试用 Cookie / Bearer
              认登录身份：认出来注入真实身份并续期，认不出注入实例兜底账号
              （<span className="mono">public-default-user-id</span>），请求照常转发。
              适合「登录了就是本人、没登录也能看」的新应用。
            </FormNotice>
          ) : form.identityMode === 'passthrough' ? (
            <FormNotice tone="warn">
              保留客户端自带的 <span className="mono">X-User-Id</span>，网关不校验也不覆盖——
              调用方报谁就是谁。只给不登录的 Java 旧应用用；渲染时会带原因与到期时间
              （2030-01-01），到期自动恢复剥离。
            </FormNotice>
          ) : null}
          {form.apiEnabled ? (
            <FormNotice tone="warn">
              这条路由已启用旧开放 API，访问策略固定为 <span className="mono">api</span>：
              按 authCode + SM2 签名验证机器调用，上面的普通用户认证三态不再参与判断。
            </FormNotice>
          ) : form.auth !== null && (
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
          <section className="df-sec" data-field="api">
            <h3 className="df-sec-t">旧开放 API（ApiTo / Vro）</h3>
            <p className="df-sec-d">
              启用后访问策略固定为 <span className="mono">api</span>，不再走普通用户 JWT 认证。
              源方法与源路径仍在「匹配」页配置；这里只定义验签通过后如何调用上游。
            </p>
            <div className="mb-3 flex items-center gap-3">
              <Toggle checked={form.apiEnabled} onChange={(v) => set('apiEnabled', v)} label="启用开放 API 协议转换" />
              {form.apiEnabled && <span className="text-[11.5px] text-warn">保存后需重新发布</span>}
            </div>
            {form.apiEnabled && (
              <div className="grid gap-3.5">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <Field label="上游方法" required>
                    <select
                      className="select"
                      value={form.destMethod}
                      onChange={(e) => set('destMethod', e.target.value)}
                    >
                      {['POST', 'GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'].map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </Field>
                  <Field
                    label="参数放在"
                    hint="BODY：业务 JSON 作为请求体；QUERY：一级字段逐项放到 URL query"
                  >
                    <select
                      className="select"
                      value={form.isBody ? 'body' : 'query'}
                      onChange={(e) => set('isBody', e.target.value === 'body')}
                    >
                      <option value="body">BODY（JSON 请求体）</option>
                      <option value="query">QUERY（URL 查询参数）</option>
                    </select>
                  </Field>
                </div>
                <Field
                  label="上游精确路径"
                  required
                  error={attempted && apiMissing.length > 0 ? '必须是以单个 / 开头的上游路径，可带固定 query' : undefined}
                  hint="例如 /adm/person/save?source=openapi；不使用「转发」页的 URI 改写规则。目标 Host / 负载均衡器仍在「转发」页选择。"
                >
                  <input
                    className="input mono"
                    value={form.destUri}
                    onChange={(e) => set('destUri', e.target.value)}
                    placeholder="/api/person/save"
                  />
                </Field>
                <details className="df-raw-json">
                  <summary>旧转换脚本归档（不执行）</summary>
                  <div className="df-raw-json-body grid gap-3">
                    <Field label="脚本类型" hint="仅迁移旧配置供查阅，gatex 不会执行脚本">
                      <input
                        className="input mono"
                        value={form.scriptType}
                        onChange={(e) => set('scriptType', e.target.value)}
                        placeholder="例如 groovy；可留空"
                      />
                    </Field>
                    <Field label="脚本内容">
                      <textarea
                        className="textarea mono"
                        rows={5}
                        spellCheck={false}
                        value={form.scriptText}
                        onChange={(e) => set('scriptText', e.target.value)}
                      />
                    </Field>
                  </div>
                </details>
                <FormNotice tone="warn">
                  开放 API 响应会缓冲完整上游 JSON 并重新签名，不适合文件上传/下载或流式接口；
                  授权公钥与响应签名私钥在「开放 API」视图维护。
                </FormNotice>
              </div>
            )}
          </section>
          <section className="df-sec" data-field="appCode">
            <h3 className="df-sec-t">桌面应用认证绑定（可选）</h3>
            <p className="df-sec-d">
              填写 adm 应用的稳定编码（app_code）。绑定后网关要求真实桌面登录，再按应用解析凭证并处理上游认证；
              即使适配器为 none，也会校验用户对该应用的可见性。发布前会向 adm 核对应用是否存在、启用及适配器是否兼容。
              留空即解除绑定，原路由行为不变；公共静态页不要绑定。
            </p>
            <Field
              label="应用编码"
              hint="例如 consul、rabbitmq、node-red；仅支持小写字母、数字和连字符，最长 50 个字符。请填写已存在且启用的 adm 应用编码。"
              error={appCodeIssue ?? undefined}
            >
              <input
                className="input mono"
                value={form.appCode}
                onChange={(e) => set('appCode', e.target.value)}
                placeholder="留空 = 不绑定"
                maxLength={80}
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
          </section>
          <section className="df-sec">
            <h3 className="df-sec-t">日志（可选）</h3>
            <p className="df-sec-d">留空表示用默认（不额外记录）。</p>
            <LogEditor value={form.logJson} onChange={(v) => set('logJson', v)} />
          </section>
          <section className="df-sec">
            <h3 className="df-sec-t">响应过滤器（可选）</h3>
            <p className="df-sec-d">
              留空不过滤。登录令牌由 adm-svr 签发，网关不再做登录签名。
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
