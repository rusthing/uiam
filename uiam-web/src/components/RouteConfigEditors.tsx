/**
 * 路由配置的图形化编辑器。
 *
 * 设计原则：
 * 1. **结构化编辑只是常用字段的快捷方式**，原生 JSON 永远是最终的逃生口——
 *    gatex 的 schema 会加字段，前端的图形化面板永远追不上，所以每一项都保留
 *    「原生 JSON」折叠区，图形面板改完写回 JSON，JSON 改完图形面板跟着读。
 * 2. **不改未知字段**：解析成字典后只覆盖图形面板管理的键，其余原样保留，
 *    避免打开编辑器就把手工加的高级配置擦掉。
 * 3. **类型切换给模板**：换 matcher/to 类型时套用对应模板，保留 TypeSelect 的撤销习惯。
 */
import { useMemo } from 'react'
import { parseJson, prettyJson, toShape, matcherShape } from '../lib/format'
import { JsonEditor, type JsonTemplate } from './JsonEditor'
import { Field, TypeSelect } from './ui'

type Dict = Record<string, unknown>

function asDict(v: unknown): Dict | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Dict) : null
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}
function bool(v: unknown): boolean {
  return v === true
}

/** 把图形面板的补丁写回 JSON 文本；写不进去就原样返回（上层 JSON 编辑器会标红）。 */
function patchJson(value: string, patch: (d: Dict) => Dict): string {
  const d = asDict(parseJson(value))
  if (!d) return value
  return prettyJson(JSON.stringify(patch(d)))
}

/** 只写非空值；空串按字段语义决定是删键还是写空。 */
function setIf(d: Dict, key: string, value: string, keepEmpty = false) {
  if (value.trim() || keepEmpty) d[key] = value
  else delete d[key]
}

/** 原生 JSON 折叠区：默认收起，点开才占用空间。 */
function RawJson({
  label,
  value,
  onChange,
  rows = 4,
  templates,
  placeholder,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  rows?: number
  templates?: JsonTemplate[]
  placeholder?: string
}) {
  return (
    <details className="df-raw-json">
      <summary>{label} · 原生 JSON（高级）</summary>
      <div className="df-raw-json-body">
        <JsonEditor
          value={value}
          onChange={onChange}
          rows={rows}
          templates={templates}
          placeholder={placeholder}
        />
      </div>
    </details>
  )
}

const MATCHER_TYPES: Record<string, string> = {
  Prefix: '{"type":"Prefix","urn":["/api"]}',
  Exact: '{"type":"Exact","urn":["/health"]}',
  Host: '{"type":"Host","addr":"example.com"}',
  Regex: '{"type":"Regex","regex":"^/v[0-9]+/"}',
  Service: '{"type":"Service","svc-name":["adm-svr"]}',
  Default: '{"type":"Default"}',
}

/** 匹配条件：类型 + 主路径/主机/正则/服务名，字段随类型切换。 */
export function MatcherEditor({
  value,
  onChange,
}: {
  value: string
  onChange: (v: string) => void
}) {
  const shape = useMemo(() => matcherShape(value), [value])
  const d = useMemo(() => asDict(parseJson(value)) ?? {}, [value])
  const type = shape.type || 'Prefix'
  const urn = Array.isArray(d.urn) ? d.urn : Array.isArray(d.url) ? d.url : []
  const firstUrn = typeof urn[0] === 'string' ? urn[0] : str(asDict(urn[0])?.url)

  const writeUrn = (next: string) =>
    onChange(
      patchJson(value, (obj) => {
        const key = Array.isArray(obj.urn) ? 'urn' : Array.isArray(obj.url) ? 'url' : 'urn'
        obj[key] = next
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
        return obj
      }),
    )

  return (
    <div className="df-graph-editor">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="匹配类型" hint="换类型会套用模板，可撤销">
          <TypeSelect
            templates={MATCHER_TYPES}
            value={value}
            onChange={onChange}
          />
        </Field>
        {(type === 'Prefix' || type === 'Exact') && (
          <Field label="路径（urn）" hint="一行一个，命中即停">
            <input
              className="input"
              value={firstUrn}
              onChange={(e) => writeUrn(e.target.value)}
              placeholder="/api"
            />
          </Field>
        )}
        {type === 'Host' && (
          <Field label="主机名（addr）">
            <input
              className="input"
              value={str(d.addr)}
              onChange={(e) =>
                onChange(patchJson(value, (obj) => { setIf(obj, 'addr', e.target.value); return obj }))
              }
              placeholder="example.com"
            />
          </Field>
        )}
        {type === 'Regex' && (
          <Field label="正则表达式（regex）">
            <input
              className="input"
              value={str(d.regex)}
              onChange={(e) =>
                onChange(patchJson(value, (obj) => { setIf(obj, 'regex', e.target.value); return obj }))
              }
              placeholder="^/v[0-9]+/"
            />
          </Field>
        )}
        {type === 'Service' && (
          <Field label="服务名（svc-name）" hint="一行一个">
            <input
              className="input"
              value={(Array.isArray(d['svc-name']) ? d['svc-name'] : []).join('\n')}
              onChange={(e) =>
                onChange(
                  patchJson(value, (obj) => {
                    obj['svc-name'] = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean)
                    return obj
                  }),
                )
              }
              placeholder="adm-svr"
            />
          </Field>
        )}
      </div>
      <RawJson label="匹配条件" value={value} onChange={onChange} rows={5} />
    </div>
  )
}

const TO_TYPES: Record<string, string> = {
  LoadBalancer: '{"type":"LoadBalancer","name":"","preserve-host":true}',
  Host: '{"type":"Host","addr":"127.0.0.1:8080","preserve-host":true}',
  Static: '{"type":"Static","spa":true}',
}

/** 转发目标：类型 + 关键字段（LB 名 / Host 地址 / SPA），带 keep-preserve-host 勾选。 */
export function ToEditor({
  value,
  onChange,
  balancerNames = [],
}: {
  value: string
  onChange: (v: string) => void
  balancerNames?: string[]
}) {
  const shape = useMemo(() => toShape(value), [value])
  const type = shape.type || 'LoadBalancer'
  return (
    <div className="df-graph-editor">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="目标类型" hint="换类型会套用模板，可撤销">
          <TypeSelect templates={TO_TYPES} value={value} onChange={onChange} />
        </Field>
        {type === 'LoadBalancer' && (
          <Field label="负载均衡器名称" hint="对应网关配置里的 balancer name">
            <input
              className="input"
              list="df-lb-names"
              value={shape.name ?? ''}
              onChange={(e) =>
                onChange(patchJson(value, (obj) => { setIf(obj, 'name', e.target.value, true); return obj }))
              }
              placeholder="选择或输入名称"
            />
            <datalist id="df-lb-names">
              {balancerNames.map((n) => <option key={n} value={n} />)}
            </datalist>
          </Field>
        )}
        {type === 'Host' && (
          <Field label="上游地址（addr）" hint="host:port，不含 scheme">
            <input
              className="input"
              value={shape.addr ?? ''}
              onChange={(e) =>
                onChange(patchJson(value, (obj) => { setIf(obj, 'addr', e.target.value); return obj }))
              }
              placeholder="127.0.0.1:8080"
            />
          </Field>
        )}
        {type === 'Static' && (
          <Field label="SPA 回退" hint="找不到文件时返回 index.html">
            <label className="df-inline-check">
              <input
                type="checkbox"
                checked={Boolean(shape.spa)}
                onChange={(e) =>
                  onChange(patchJson(value, (obj) => { obj.spa = e.target.checked; return obj }))
                }
              />
              启用 SPA history 回退
            </label>
          </Field>
        )}
        {type !== 'Static' && (
          <Field label="透传 Host 头" hint="关掉则改写为上游地址">
            <label className="df-inline-check">
              <input
                type="checkbox"
                checked={shape.preserveHost !== false}
                onChange={(e) =>
                  onChange(patchJson(value, (obj) => { obj['preserve-host'] = e.target.checked; return obj }))
                }
              />
              preserve-host
            </label>
          </Field>
        )}
      </div>
      <RawJson label="转发目标" value={value} onChange={onChange} rows={5} />
    </div>
  )
}

/** 日志配置：request/response 的开关与体积上限。 */
export function LogEditor({
  value,
  onChange,
}: {
  value: string
  onChange: (v: string) => void
}) {
  const d = useMemo(() => asDict(parseJson(value)) ?? {}, [value])
  const req = asDict(d.request)
  const resp = asDict(d.response)
  const toggle = (which: 'request' | 'response', key: string, on: boolean) =>
    onChange(
      patchJson(value, (obj) => {
        const section = asDict(obj[which]) ?? {}
        if (on) section[key] = true
        else delete section[key]
        obj[which] = section
        return obj
      }),
    )
  return (
    <div className="df-graph-editor">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="请求" hint="记录请求的哪部分">
          <div className="df-check-row">
            <label className="df-inline-check"><input type="checkbox" checked={bool(req?.headers)} onChange={(e) => toggle('request', 'headers', e.target.checked)} /> headers</label>
            <label className="df-inline-check"><input type="checkbox" checked={bool(req?.body)} onChange={(e) => toggle('request', 'body', e.target.checked)} /> body</label>
          </div>
        </Field>
        <Field label="响应" hint="记录响应的哪部分">
          <div className="df-check-row">
            <label className="df-inline-check"><input type="checkbox" checked={bool(resp?.headers)} onChange={(e) => toggle('response', 'headers', e.target.checked)} /> headers</label>
            <label className="df-inline-check"><input type="checkbox" checked={bool(resp?.body)} onChange={(e) => toggle('response', 'body', e.target.checked)} /> body</label>
          </div>
        </Field>
      </div>
      <RawJson
        label="日志配置"
        value={value}
        onChange={onChange}
        rows={3}
        placeholder='{"request":{},"response":{}}'
        templates={[
          { label: '请求+响应', json: '{"request":{},"response":{}}' },
          { label: '只记请求', json: '{"request":{}}' },
        ]}
      />
    </div>
  )
}

/** 路由级超时的五个可覆盖项：键名与 gatex `RouteTimeoutConfig` 一致（kebab-case）。 */
const TIMEOUT_FIELDS = [
  { key: 'connect', label: '建连 connect', hint: 'TCP 握手，如 2s' },
  { key: 'total-connect', label: '建连总超时 total-connect', hint: '含 DNS 解析，如 3s' },
  {
    key: 'read',
    label: '读超时 read',
    hint: '首字节等待与两次数据之间的间隔，不是整个响应时长；WebSocket 不生效',
  },
  { key: 'write', label: '写超时 write', hint: '如 10s' },
  { key: 'idle', label: '空闲回收 idle', hint: '连接池里的空闲连接，如 60s' },
] as const

/**
 * 路由级上游超时：五项各自可留空，**留空即继承全局默认值**。
 *
 * 慢接口（导出、报表、长轮询）与普通 API 不该共用一套超时：全局定得宽松，
 * 僵死的上游会把连接池占满；定得紧，慢接口永远失败。所以这里刻意不做
 * 「全部填满才算配好」的校验——只覆盖需要改的那一项才是常态。
 */
export function TimeoutEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const d = useMemo(() => asDict(parseJson(value)) ?? {}, [value])
  const setDuration = (key: string, text: string) =>
    onChange(
      patchJson(value || '{}', (obj) => {
        setIf(obj, key, text.trim())
        return obj
      }),
    )
  const configured = TIMEOUT_FIELDS.filter((f) => str(d[f.key])).length

  return (
    <div className="df-graph-editor">
      <div className="grid gap-3 sm:grid-cols-2">
        {TIMEOUT_FIELDS.map((f) => (
          <Field key={f.key} label={f.label} hint={f.hint}>
            <input
              className="input"
              value={str(d[f.key])}
              onChange={(e) => setDuration(f.key, e.target.value)}
              placeholder="留空 = 用全局默认值"
            />
          </Field>
        ))}
      </div>
      <p className="df-hint">
        {configured === 0
          ? '五项都留空，这条路由全部继承全局默认超时。'
          : `已覆盖 ${configured} 项，其余继承全局默认值。单位可写 500ms / 2s / 1m。`}
      </p>
      <RawJson
        label="上游超时"
        value={value}
        onChange={onChange}
        rows={3}
        placeholder='{"read":"60s"}'
        templates={[
          { label: '慢接口（读 60s）', json: '{"read":"60s"}' },
          { label: '快速失败', json: '{"connect":"1s","read":"5s"}' },
        ]}
      />
    </div>
  )
}

/**
 * 路由级限流（令牌桶）。
 *
 * 桶状态在网关进程内，所以是**每副本**限流：三个副本各放行 `qps`，合计约
 * `3 × qps`。要全局精确额度得走 Redis，代价是每请求一次网络往返——先给每条
 * 路由一个兜底阈值，防止单客户端或单接口把整个网关拖垮，这就够了。
 */
export function LimitEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const d = useMemo(() => asDict(parseJson(value)) ?? {}, [value])
  const enabled = Object.keys(d).length > 0
  const qps = str(d.qps)
  const burst = str(d.burst)
  const perUser = bool(d['per-user'])

  const patch = (fn: (obj: Dict) => void) =>
    onChange(
      patchJson(value || '{}', (obj) => {
        fn(obj)
        return obj
      }),
    )

  const toggle = (on: boolean) =>
    onChange(on ? prettyJson(JSON.stringify({ qps: 100 })) : '')

  return (
    <div className="df-graph-editor">
      <label className="df-inline-check">
        <input type="checkbox" checked={enabled} onChange={(e) => toggle(e.target.checked)} />
        启用限流
      </label>
      {enabled && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="每秒放行 qps" hint="必须大于 0；配 0 网关会拒绝装配">
            <input
              className="input"
              inputMode="numeric"
              value={qps}
              onChange={(e) =>
                patch((obj) => {
                  const n = Number(e.target.value.trim())
                  if (e.target.value.trim() && Number.isFinite(n)) obj.qps = n
                  else delete obj.qps
                })
              }
            />
          </Field>
          <Field label="桶容量 burst" hint="允许的瞬时突发，留空等于 qps">
            <input
              className="input"
              inputMode="numeric"
              value={burst}
              onChange={(e) =>
                patch((obj) => {
                  const n = Number(e.target.value.trim())
                  if (e.target.value.trim() && Number.isFinite(n)) obj.burst = n
                  else delete obj.burst
                })
              }
            />
          </Field>
          <Field label="按用户限流 per-user" hint="要求路由已开启认证，否则共用一个匿名桶">
            <label className="df-inline-check">
              <input
                type="checkbox"
                checked={perUser}
                onChange={(e) =>
                  patch((obj) => {
                    if (e.target.checked) obj['per-user'] = true
                    else delete obj['per-user']
                  })
                }
              />
              每个用户各自 qps
            </label>
          </Field>
        </div>
      )}
      {!enabled && <p className="df-hint">未限流。这条路由按上游能力接全量流量。</p>}
      <RawJson
        label="限流"
        value={value}
        onChange={onChange}
        rows={3}
        placeholder='{"qps":50,"burst":100}'
        templates={[
          { label: '接口兜底 50 qps', json: '{"qps":50,"burst":100}' },
          { label: '按用户 10 qps', json: '{"qps":10,"per-user":true}' },
        ]}
      />
    </div>
  )
}

/** 响应过滤器：列出已启用的过滤器，逐个给常用字段，复杂的走原生 JSON。 */
export function FiltersEditor({
  value,
  onChange,
  templates,
}: {
  value: string
  onChange: (v: string) => void
  templates: JsonTemplate[]
}) {
  const d = useMemo(() => asDict(parseJson(value)), [value])
  const redirect = asDict(d?.redirect)
  const login = asDict(d?.['login-sign'])
  const htmlReplace = Array.isArray(d?.['html-replace']) ? d['html-replace'] : []
  const hasAny = Boolean(d && Object.keys(d).length)

  const setSection = (key: string, on: boolean, seed: string) =>
    onChange(
      patchJson(value || '{}', (obj) => {
        if (on) {
          const seedDict = asDict(parseJson(seed))
          if (seedDict) Object.assign(obj, seedDict)
        } else delete obj[key]
        return obj
      }),
    )

  return (
    <div className="df-graph-editor">
      <div className="df-filter-grid">
        <label className="df-inline-check">
          <input
            type="checkbox"
            checked={Boolean(redirect)}
            onChange={(e) => setSection('redirect', e.target.checked, '{"redirect":{"location-prefix":"/"}}')}
          />
          重定向 redirect
        </label>
        <label className="df-inline-check">
          <input
            type="checkbox"
            checked={htmlReplace.length > 0}
            onChange={(e) => setSection('html-replace', e.target.checked, '{"html-replace":["/v1/:/consul/v1/"]}')}
          />
          HTML 替换 html-replace
        </label>
        <label className="df-inline-check">
          <input
            type="checkbox"
            checked={Boolean(login)}
            onChange={(e) =>
              setSection(
                'login-sign',
                e.target.checked,
                '{"login-sign":{"path":"POST:^/api/login$","destinations":["body-extra"],"private-key-path":"/usr/local/myapp/jwt-es512.pem"}}',
              )
            }
          />
          登录签名 login-sign
        </label>
      </div>
      {redirect && (
        <Field label="重定向前缀（location-prefix）">
          <input
            className="input"
            value={str(redirect['location-prefix'])}
            onChange={(e) =>
              onChange(patchJson(value, (obj) => {
                const r = asDict(obj.redirect) ?? {}
                setIf(r, 'location-prefix', e.target.value)
                obj.redirect = r
                return obj
              }))
            }
            placeholder="/kibana"
          />
        </Field>
      )}
      {login && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="登录路径（path）" hint="方法:正则，如 POST:^/api/login$">
            <input
              className="input"
              value={str(login.path)}
              onChange={(e) =>
                onChange(patchJson(value, (obj) => {
                  const l = asDict(obj['login-sign']) ?? {}
                  setIf(l, 'path', e.target.value)
                  obj['login-sign'] = l
                  return obj
                }))
              }
            />
          </Field>
          <Field label="私钥路径" hint="容器内 PEM 路径，不贴私钥正文">
            <input
              className="input"
              value={str(login['private-key-path'])}
              onChange={(e) =>
                onChange(patchJson(value, (obj) => {
                  const l = asDict(obj['login-sign']) ?? {}
                  setIf(l, 'private-key-path', e.target.value)
                  obj['login-sign'] = l
                  return obj
                }))
              }
            />
          </Field>
        </div>
      )}
      {!hasAny && (
        <p className="df-hint">未启用任何过滤器。勾选上面的开关，或在原生 JSON 里手写。</p>
      )}
      <RawJson
        label="响应过滤器"
        value={value}
        onChange={onChange}
        rows={4}
        placeholder='{"redirect":{"location-prefix":"/kibana"}}'
        templates={templates}
      />
    </div>
  )
}
