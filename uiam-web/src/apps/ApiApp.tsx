/**
 * 接口速查：全后端接口目录。
 *
 * 这里**不再有任何手写接口表**。上一版的 22 行是抄自 `api.ts` 的静态清单，
 * 路由加一个、改一个路径，它就开始说谎，而且没有任何信号提示它旧了。
 *
 * 现在这一屏的内容全部来自后台聚合：每个服务的 `/{svc}/openapi.json`
 * （由 `#[router]` + `#[utoipa::path]` 同源生成）与 `adm` 的路由登记表对账。
 *
 * 状态就是排错顺序，五个都摆在图例里：
 * - 绿 `ok`：代码里有、权限登记表里也有，网关会按 `accessPolicy` 判权；
 * - 红 `uncovered`：代码里有、登记表里没有 —— 网关 `enforce` 会当「未登记」拒绝，
 *   这是发版后最常踩的一个坑；
 * - 灰 `stale`：登记表里有、代码里没有 —— 路由删了没同步声明，权限点成了空挂；
 * - 红标 `drift`：注解写了、路由没注册 —— `#[utoipa::path]` 声明了一个
 *   `#[router]` 里不存在的路径，文档说有、实际 404。这一层只有各服务自己算得出来
 *   （要拿 `ROUTE_SPEC_SLICE` 比），所以由契约文档的 `x-robotech.unregistered` 带出来。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { ApiCatalogDetail, ApiCatalogOverview, ApiCatalogPage, ApiCatalogRoute } from '../lib/types'
import { Drawer } from '../components/ui'
import { IconCheck, IconCopy, IconRefresh } from '../components/icons'
import { useToast } from '../components/Toast'
import { copyText } from '../lib/clipboard'
import { flattenSchema, jsonContentSchema, refName, renderType } from './apiSchema'
import type { FieldRow, JsonObject } from './apiSchema'

const PAGE_SIZE = 50

const STATE_META: Record<string, { label: string; tone: string; hint: string }> = {
  ok: { label: '已登记', tone: 'ok', hint: '代码与权限登记一致，网关按策略判权' },
  uncovered: { label: '未登记', tone: 'danger', hint: '代码里有、登记表里没有：网关 enforce 会拒绝' },
  stale: { label: '已失效', tone: 'warn', hint: '登记表里有、代码里没有：路由已删，声明没跟上' },
  drift: {
    label: '注解漂移',
    tone: 'danger',
    hint: '注解声明了、路由表里没有：文档说有，实际 404',
  },
  unknown: { label: '未对账', tone: 'mute', hint: '这次没拉到登记表，无法判定' },
}

const SOURCE_LABEL: Record<string, string> = {
  typed: '有 schema',
  route: '仅路由',
  registry: '仅登记',
}

/** 方法配色复用现有 badge 色调（没有单独的 blue/green，别自造一套） */
function methodTone(method: string): 'brand' | 'ok' | 'warn' | 'danger' | 'mute' {
  switch (method) {
    case 'GET':
      return 'brand'
    case 'POST':
      return 'ok'
    case 'PUT':
    case 'PATCH':
      return 'warn'
    case 'DELETE':
      return 'danger'
    default:
      return 'mute'
  }
}

function age(ms: number): string {
  if (ms < 1000) return '刚刚'
  if (ms < 60_000) return `${Math.floor(ms / 1000)} 秒前`
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分钟前`
  return `${Math.floor(ms / 3_600_000)} 小时前`
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** 字段表：一行一个字段，嵌套字段按路径缩进 */
function FieldTable({ rows }: { rows: FieldRow[] }) {
  return (
    <table className="tbl catalog-schema">
      <thead>
        <tr>
          <th>字段</th>
          <th style={{ width: 190 }}>类型</th>
          <th>说明</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name}>
            <td className="mono" style={{ paddingLeft: 12 + row.depth * 18 }}>
              {row.name.slice(row.name.lastIndexOf('.') + 1)}
              {row.required && <span className="catalog-required">必填</span>}
              {row.deprecated && <span className="catalog-required tone-warn">已弃用</span>}
            </td>
            <td className="mono">{row.type}</td>
            <td className="catalog-summary">{row.description ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** 一段 schema：标题 + 字段表；没有字段时给出原因，而不是空白 */
function SchemaBlock({
  title,
  schema,
  schemas,
  hint,
}: {
  title: string
  schema: unknown
  schemas: Record<string, JsonObject>
  hint?: string
}) {
  const summary = flattenSchema(schema, schemas)
  return (
    <div className="catalog-block">
      <h4 className="catalog-detail-title">
        {title}
        {summary.name !== 'inline' && <span className="catalog-ref-name mono">{summary.name}</span>}
        {hint && <span className="catalog-block-hint">{hint}</span>}
      </h4>
      {summary.rows.length > 0 ? (
        <FieldTable rows={summary.rows} />
      ) : (
        <div className="catalog-summary catalog-block-empty">{summary.note ?? '没有字段'}</div>
      )}
    </div>
  )
}

/** 参数表：路径 / 查询 / 头 / Cookie 一起列，`in` 单独一列 */
function ParamBlock({ parameters, schemas }: { parameters: unknown[]; schemas: Record<string, JsonObject> }) {
  if (parameters.length === 0) return null
  return (
    <div className="catalog-block">
      <h4 className="catalog-detail-title">参数</h4>
      <table className="tbl catalog-schema">
        <thead>
          <tr>
            <th>名称</th>
            <th style={{ width: 80 }}>位置</th>
            <th style={{ width: 170 }}>类型</th>
            <th>说明</th>
          </tr>
        </thead>
        <tbody>
          {parameters.map((raw, index) => {
            const param = asObject(raw) ?? {}
            const schema = asObject(param.schema)
            return (
              <tr key={`${text(param.name) ?? index}:${text(param.in) ?? ''}`}>
                <td className="mono">
                  {text(param.name) ?? '—'}
                  {param.required === true && <span className="catalog-required">必填</span>}
                </td>
                <td className="mono">{text(param.in) ?? '—'}</td>
                <td className="mono">{renderType(schema ?? { type: text(param.in) }, schemas)}</td>
                <td className="catalog-summary">{text(param.description) ?? ''}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** 全部响应码；每个码给状态说明 + 响应体字段 */
function ResponseBlock({
  responses,
  schemas,
}: {
  responses: Record<string, unknown>
  schemas: Record<string, JsonObject>
}) {
  const codes = Object.keys(responses)
  if (codes.length === 0) return null
  return (
    <div className="catalog-block">
      <h4 className="catalog-detail-title">响应</h4>
      {codes.map((code) => {
        const response = asObject(responses[code]) ?? {}
        const schema = jsonContentSchema(response.content)
        const summary = schema ? flattenSchema(schema, schemas) : null
        return (
          <details key={code} className="catalog-response" open={codes.length <= 2}>
            <summary>
              <span className={`badge badge-${code.startsWith('2') ? 'ok' : 'warn'}`}>{code}</span>
              <span className="catalog-response-desc">{text(response.description) ?? ''}</span>
              {summary && summary.name !== 'inline' && (
                <span className="catalog-ref-name mono">{summary.name}</span>
              )}
            </summary>
            {summary ? (
              summary.rows.length > 0 ? (
                <FieldTable rows={summary.rows} />
              ) : (
                <div className="catalog-summary catalog-block-empty">{summary.note ?? '无响应体'}</div>
              )
            ) : (
              <div className="catalog-summary catalog-block-empty">无响应体</div>
            )}
          </details>
        )
      })}
    </div>
  )
}

export function ApiApp() {
  const [overview, setOverview] = useState<ApiCatalogOverview | null>(null)
  const [page, setPage] = useState<ApiCatalogPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [showServices, setShowServices] = useState(false)

  const [svc, setSvc] = useState('')
  const [state, setState] = useState('')
  const [source, setSource] = useState('')
  // 输入框与「生效的关键字」分开：每敲一个字就发一次请求会把后端打成筛子，
  // 而且返回顺序不保证，慢的那条会把新结果盖掉。300ms 是打字停顿的经验值。
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [pageNo, setPageNo] = useState(1)

  const [detail, setDetail] = useState<ApiCatalogDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailPending, setDetailPending] = useState(false)
  // 请求序号：只有最后发出的那次允许写状态。筛选、翻页、刷新都会并发触发取数。
  const requestSeq = useRef(0)

  useEffect(() => {
    if (keywordInput === keyword) return
    const timer = window.setTimeout(() => {
      setKeyword(keywordInput)
      setPageNo(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [keywordInput, keyword])

  const load = useCallback(
    async (targetPage: number) => {
      const seq = ++requestSeq.current
      setLoading(true)
      try {
        const [head, list] = await Promise.all([
          api.apiCatalog.overview(),
          api.apiCatalog.page({
            svc: svc || undefined,
            state: state || undefined,
            source: source || undefined,
            keyword: keyword.trim() || undefined,
            page: targetPage,
            pageSize: PAGE_SIZE,
          }),
        ])
        if (seq !== requestSeq.current) return
        setOverview(head)
        setPage(list)
        setError(null)
      } catch (e) {
        if (seq !== requestSeq.current) return
        setError(e instanceof ApiError ? e.message : String(e))
      } finally {
        if (seq === requestSeq.current) setLoading(false)
      }
    },
    [svc, state, source, keyword],
  )

  useEffect(() => {
    void load(pageNo)
  }, [load, pageNo])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const head = await api.apiCatalog.refresh()
      setOverview(head)
      await load(1)
      setPageNo(1)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setRefreshing(false)
    }
  }, [load])

  const onPick = useCallback(async (row: ApiCatalogRoute) => {
    const seq = ++requestSeq.current
    setDetailError(null)
    setDetail(null)
    setDetailPending(true)
    try {
      const next = await api.apiCatalog.detail(row.method, row.shape, row.svc)
      if (seq !== requestSeq.current) return
      setDetail(next)
    } catch (e) {
      if (seq !== requestSeq.current) return
      setDetailError(e instanceof ApiError ? e.message : String(e))
    } finally {
      if (seq === requestSeq.current) setDetailPending(false)
    }
  }, [])

  const totalPages = useMemo(() => {
    if (!page || page.pageSize <= 0) return 1
    return Math.max(1, Math.ceil(page.total / page.pageSize))
  }, [page])

  return (
    <div className="pane">
      <div className="pane-head">
        <div>
          <div className="pane-title">接口速查</div>
          <div className="pane-desc">
            全后端接口的统一清单 · 契约来自各服务 <span className="mono">/{'{svc}'}/openapi.json</span> ·
            与权限登记表对账
            {overview && (
              <>
                <span> · </span>
                快照 {age(overview.ageMs)}
              </>
            )}
          </div>
        </div>
        <div className="pane-actions">
          <button
            className="btn btn-sm"
            onClick={() => setShowServices((value) => !value)}
            disabled={!overview}
          >
            {showServices ? '收起服务概况' : '服务概况'}
          </button>
          <button className="btn btn-sm" onClick={onRefresh} disabled={refreshing || loading}>
            <IconRefresh size={14} />
            {refreshing ? '重建中…' : '重建快照'}
          </button>
        </div>
      </div>

      {showServices && overview && (
        <div className="table-wrap catalog-services">
          <table className="tbl">
            <thead>
              <tr>
                <th style={{ width: 110 }}>服务</th>
                <th style={{ width: 150 }}>登记归属</th>
                <th style={{ width: 96 }}>接口</th>
                <th style={{ width: 120 }}>schema 覆盖</th>
                <th style={{ width: 90 }}>权限欠账</th>
                <th style={{ width: 90 }}>失效声明</th>
                <th style={{ width: 90 }}>注解漂移</th>
                <th>契约</th>
              </tr>
            </thead>
            <tbody>
              {overview.services.map((item) => {
                const ratio = item.total > 0 ? item.typed / item.total : 0
                return (
                  <tr
                    key={item.key}
                    onClick={() => {
                      setSvc(item.key)
                      setPageNo(1)
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <td className="mono">{item.key}</td>
                    <td className="mono catalog-summary">{item.registrySvc ?? '—'}</td>
                    <td className="mono">{item.reachable ? item.total : '拉取失败'}</td>
                    <td className="mono">
                      {(ratio * 100).toFixed(1)}%
                      <div className="catalog-bar">
                        <span style={{ width: `${Math.round(ratio * 100)}%` }} />
                      </div>
                    </td>
                    <td className="mono">
                      {item.uncovered > 0 ? (
                        <span className="badge badge-danger">{item.uncovered}</span>
                      ) : (
                        '0'
                      )}
                    </td>
                    <td className="mono">
                      {item.stale > 0 ? <span className="badge badge-warn">{item.stale}</span> : '0'}
                    </td>
                    <td className="mono">
                      {item.drift > 0 ? <span className="badge badge-danger">{item.drift}</span> : '0'}
                    </td>
                    <td className="mono catalog-summary">
                      {`/${item.key}/openapi.json`}
                      {item.error && <div className="tone-danger">{item.error}</div>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {overview && (
        <div className="catalog-stats">
          <button
            type="button"
            className={`catalog-stat${state === '' ? ' is-on' : ''}`}
            onClick={() => {
              setState('')
              setPageNo(1)
            }}
          >
            <b>{overview.total}</b>
            <span>接口总数</span>
          </button>
          <button
            type="button"
            className={`catalog-stat tone-ok${state === 'ok' ? ' is-on' : ''}`}
            onClick={() => {
              setState(state === 'ok' ? '' : 'ok')
              setPageNo(1)
            }}
          >
            <b>{overview.ok}</b>
            <span>已登记</span>
          </button>
          <button
            type="button"
            className={`catalog-stat tone-danger${state === 'uncovered' ? ' is-on' : ''}`}
            onClick={() => {
              setState(state === 'uncovered' ? '' : 'uncovered')
              setPageNo(1)
            }}
          >
            <b>{overview.uncovered}</b>
            <span>权限欠账</span>
          </button>
          <button
            type="button"
            className={`catalog-stat tone-warn${state === 'stale' ? ' is-on' : ''}`}
            onClick={() => {
              setState(state === 'stale' ? '' : 'stale')
              setPageNo(1)
            }}
          >
            <b>{overview.stale}</b>
            <span>失效声明</span>
          </button>
          <button
            type="button"
            className={`catalog-stat tone-danger${state === 'drift' ? ' is-on' : ''}`}
            onClick={() => {
              setState(state === 'drift' ? '' : 'drift')
              setPageNo(1)
            }}
          >
            <b>{overview.drift}</b>
            <span>注解漂移</span>
          </button>
          {overview.unknown > 0 && (
            <button
              type="button"
              className={`catalog-stat tone-mute${state === 'unknown' ? ' is-on' : ''}`}
              onClick={() => {
                setState(state === 'unknown' ? '' : 'unknown')
                setPageNo(1)
              }}
            >
              <b>{overview.unknown}</b>
              <span>未对账</span>
            </button>
          )}
          <div className="catalog-stat is-static">
            <b>{(overview.coverage * 100).toFixed(1)}%</b>
            <span>schema 覆盖</span>
          </div>
        </div>
      )}

      {/* 五个状态只用颜色和 tooltip 讲不清，速查页必须一眼能读懂 */}
      {overview && (
        <div className="catalog-legend">
          {Object.entries(STATE_META).map(([key, meta]) => (
            <span key={key} className={`catalog-legend-item tone-${meta.tone}`}>
              <i />
              <b>{meta.label}</b>
              {meta.hint}
            </span>
          ))}
        </div>
      )}

      {overview?.registryError && (
        <div className="catalog-warn">
          权限登记表本次没拉到：<span className="mono">{overview.registryError}</span> ·
          三态全部显示为「未对账」，修好 <span className="mono">[api.adm]</span> 后点「重建快照」
        </div>
      )}

      {overview && overview.services.some((item) => !item.reachable) && (
        <div className="catalog-warn">
          以下服务契约拉取失败（窗口里只显示拿到的部分）：
          {overview.services
            .filter((item) => !item.reachable)
            .map((item) => (
              <div key={item.key} className="mono">
                {item.key}：{item.error}
              </div>
            ))}
        </div>
      )}

      <div className="catalog-filter">
        <select
          className="input"
          value={svc}
          onChange={(e) => {
            setSvc(e.target.value)
            setPageNo(1)
          }}
        >
          <option value="">全部服务</option>
          {overview?.services.map((item) => (
            <option key={item.key} value={item.key}>
              {item.registrySvc && item.registrySvc !== item.key
                ? `${item.key}（${item.total}）· 登记为 ${item.registrySvc}`
                : `${item.key}（${item.total}）`}
            </option>
          ))}
        </select>
        <select
          className="input"
          value={source}
          onChange={(e) => {
            setSource(e.target.value)
            setPageNo(1)
          }}
        >
          <option value="">全部来源</option>
          <option value="typed">有 schema</option>
          <option value="route">仅路由</option>
          <option value="registry">仅登记</option>
        </select>
        <input
          className="input"
          placeholder="搜路径 / 操作标识 / 摘要 / 标签 / 模块 / 字段名"
          value={keywordInput}
          onChange={(e) => setKeywordInput(e.target.value)}
        />
        <span className="catalog-count">
          {page ? `${page.total} 条` : '—'}
          {loading ? ' · 加载中' : ''}
        </span>
      </div>

      {error && <div className="catalog-warn tone-danger">{error}</div>}

      <div className="table-wrap catalog-table">
        <table className="tbl">
          <thead>
            <tr>
              <th style={{ width: 78 }}>方法</th>
              <th style={{ width: 92 }}>状态</th>
              <th>路径</th>
              <th style={{ width: 110 }}>服务 / 模块</th>
              <th style={{ width: 96 }}>策略</th>
              <th style={{ width: 96 }}>来源</th>
            </tr>
          </thead>
          <tbody>
            {page?.rows.map((row) => {
              const meta = STATE_META[row.state] ?? STATE_META.unknown
              return (
                <tr
                  key={`${row.svc}:${row.operationId}`}
                  onClick={() => void onPick(row)}
                  style={{ cursor: 'pointer' }}
                >
                  <td>
                    <span className={`badge badge-${methodTone(row.method)}`}>{row.method}</span>
                  </td>
                  <td>
                    <span className={`badge badge-${meta.tone}`} title={meta.hint}>
                      {meta.label}
                    </span>
                  </td>
                  <td className="mono" style={{ wordBreak: 'break-all' }}>
                    {row.template}
                    {row.hitFields && row.hitFields.length > 0 && (
                      <div className="catalog-summary">命中字段 {row.hitFields.join(' · ')}</div>
                    )}
                    {row.summary && <div className="catalog-summary">{row.summary}</div>}
                  </td>
                  <td className="mono">
                    {row.svc}
                    <div className="catalog-summary">{row.module}</div>
                  </td>
                  <td className="mono">{row.accessPolicy ?? '—'}</td>
                  <td className="catalog-summary">{SOURCE_LABEL[row.source] ?? row.source}</td>
                </tr>
              )
            })}
            {page && page.rows.length === 0 && !loading && (
              <tr>
                <td colSpan={6} className="catalog-empty">
                  没有匹配的接口
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="catalog-pager">
        <button className="btn btn-sm" disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)}>
          上一页
        </button>
        <span>
          {pageNo} / {totalPages}
        </span>
        <button
          className="btn btn-sm"
          disabled={pageNo >= totalPages}
          onClick={() => setPageNo(pageNo + 1)}
        >
          下一页
        </button>
      </div>

      <Drawer
        open={detail !== null || detailError !== null || detailPending}
        onClose={() => {
          setDetail(null)
          setDetailError(null)
          setDetailPending(false)
        }}
        title={detail ? detail.operationId : '接口详情'}
        subtitle={
          detail
            ? `${detail.svc} · ${detail.template} · ${STATE_META[detail.state]?.label ?? detail.state}`
            : undefined
        }
        width={760}
      >
        {detailPending && <div className="catalog-loading">正在拉这份契约…</div>}
        {detailError && <div className="catalog-warn tone-danger">{detailError}</div>}
        {detail && <DetailBody detail={detail} />}
      </Drawer>
    </div>
  )
}

/** 抽屉主体：把 OpenAPI 操作节点读成参数表 / 请求体字段 / 响应字段 */
function DetailBody({ detail }: { detail: ApiCatalogDetail }) {
  const schemas = (detail.schemas ?? {}) as Record<string, JsonObject>
  const operation = detail.operation as JsonObject
  const parameters = asArray(operation.parameters)
  const requestBody = asObject(operation.requestBody)
  const bodySchema = requestBody ? jsonContentSchema(requestBody.content) : null
  const responses = asObject(operation.responses) ?? {}
  const bodyRef = refName(bodySchema?.$ref)
  // 速查的落地动作是"把字段抄到代码里"，所以要能一次拿走
  const bodyFields = bodySchema
    ? flattenSchema(bodySchema, schemas).rows.filter((row) => row.depth === 0).map((row) => row.name)
    : []

  return (
    <div style={{ padding: '12px 20px 24px' }}>
      <div className="catalog-detail-meta">
        <span className="mono">{detail.method}</span>
        <span className="mono">{detail.shape}</span>
        <span>策略 {detail.accessPolicy ?? '—'}</span>
        <span>{STATE_META[detail.state]?.label ?? detail.state}</span>
        <span className="catalog-detail-actions">
          <CopyChip label="复制路径" text={detail.template} />
          <CopyChip label="复制标识" text={detail.operationId} />
          {bodyFields.length > 0 && <CopyChip label="复制请求字段" text={bodyFields.join('\n')} />}
        </span>
      </div>

      {text(operation.summary) && <p className="catalog-detail-summary">{text(operation.summary)}</p>}

      <ParamBlock parameters={parameters} schemas={schemas} />

      {requestBody && (
        <SchemaBlock
          title="请求体"
          schema={bodySchema}
          schemas={schemas}
          hint={requestBody.required === true ? '必填' : undefined}
        />
      )}

      <ResponseBlock responses={responses} schemas={schemas} />

      <details className="catalog-raw">
        <summary>OpenAPI 原文{bodyRef ? ` · ${bodyRef}` : ''}</summary>
        <pre className="catalog-json">{JSON.stringify(detail.operation, null, 2)}</pre>
      </details>
    </div>
  )
}

/** 一键复制：路径、操作标识、字段名都是要原样抄进代码的东西 */
function CopyChip({ label, text }: { label: string; text: string }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (await copyText(text)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } else {
      toast.error('浏览器不允许写剪贴板，请手动选中复制')
    }
  }
  return (
    <button type="button" className="btn btn-sm !h-7" onClick={copy} title={text}>
      {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
      {copied ? '已复制' : label}
    </button>
  )
}
