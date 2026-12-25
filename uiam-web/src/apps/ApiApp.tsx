/**
 * 接口速查：全后端接口目录。
 *
 * 这里**不再有任何手写接口表**。上一版的 22 行是抄自 `api.ts` 的静态清单，
 * 路由加一个、改一个路径，它就开始说谎，而且没有任何信号提示它旧了。
 *
 * 现在这一屏的内容全部来自后台聚合：每个服务的 `/{svc}/openapi.json`
 * （由 `#[router]` + `#[utoipa::path]` 同源生成）与 `adm` 的路由登记表对账。
 *
 * 状态就是排错顺序，六种都摆在图例里：
 * - 绿 `ok`：代码里有、权限登记表里也有，网关会按 `accessPolicy` 判权；
 * - 红 `uncovered`：代码里有、登记表里没有 —— 网关 `enforce` 会当「未登记」拒绝，
 *   这是发版后最常踩的一个坑；
 * - 黄 `stale`：登记表里有、代码里没有 —— 路由删了没同步声明，权限点成了空挂；
 * - 红标 `drift`：注解写了、路由没注册 —— `#[utoipa::path]` 声明了一个
 *   `#[router]` 里不存在的路径，文档说有、实际 404。这一层只有各服务自己算得出来
 *   （要拿 `ROUTE_SPEC_SLICE` 比），所以由契约文档的 `x-robotech.unregistered` 带出来；
 * - 灰 `unknown`：这次登记表没拉到，无法判定；
 * - 灰 `retired`：perm-sync 停用后留下的墓碑，保留可查，不计入接口数也不算待办。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { api, ApiError } from '../lib/api'
import type {
  ApiCatalogDetail,
  ApiCatalogOverview,
  ApiCatalogPage,
  ApiCatalogRoute,
  ApiCatalogService,
  ApiCatalogStats,
} from '../lib/types'
import { Drawer } from '../components/ui'
import {
  Badge,
  Button,
  EmptyState,
  ResetFiltersButton,
  SearchInput,
  StatCard,
  StatCardRow,
} from '../components/ui/primitives'
import { TabBar } from '../components/ui/tabs'
import {
  SpecTable,
  filterSpecRows,
  specColumnFilterParams,
  specFilterableColumns,
  type SpecColumn,
  type SpecSort,
} from '../components/SpecTable'
import { activeColumnFilters } from '../components/crud/column-filter'
import type { ColumnFilterValues } from '../components/crud/column-filter'
import { formatOrderByList, toSnakeCase, type ColumnSort } from '../components/crud/column-sort'
import { IconCheck, IconCopy, IconRefresh } from '../components/icons'
import { useToast } from '../components/Toast'
import { copyText } from '../lib/clipboard'
import { flattenSchema, jsonContentSchema, refName, renderType } from './apiSchema'
import type { FieldRow, JsonObject } from './apiSchema'

const PAGE_SIZE = 50
const DEFAULT_ORDER_BY = 'svc:asc,shape:asc,method:asc'

/** STATE_META.tone 是 `.tone-*` 的 CSS 词汇；kit Badge 用语义名，这里做一次映射 */
const KIT_TONE: Record<string, 'success' | 'danger' | 'warn' | 'neutral'> = {
  ok: 'success',
  uncovered: 'danger',
  stale: 'warn',
  drift: 'danger',
  unknown: 'neutral',
  retired: 'neutral',
}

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
  retired: {
    label: '已退役',
    tone: 'mute',
    hint: 'perm-sync 停用后留下的墓碑：保留可查，不计入接口数、也不算待办',
  },
}

const SOURCE_LABEL: Record<string, string> = {
  typed: '有 schema',
  route: '仅路由',
  registry: '仅登记',
}

const POLICY_LABEL: Record<string, string> = {
  inherit: '继承',
  public: '公开',
  authn: '仅登录',
  authz: '鉴权',
  deny: '拒绝',
  api: '接口凭证',
}

const STATE_OPTIONS = Object.entries(STATE_META).map(([value, meta]) => ({ value, label: meta.label }))
const SOURCE_OPTIONS = Object.keys(SOURCE_LABEL).map((value) => ({ value, label: SOURCE_LABEL[value] }))
const POLICY_OPTIONS = Object.keys(POLICY_LABEL).map((value) => ({ value, label: POLICY_LABEL[value] }))
const METHOD_OPTIONS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((value) => ({
  value,
  label: value,
}))

const EMPTY_STATS: ApiCatalogStats = {
  total: 0,
  typed: 0,
  ok: 0,
  uncovered: 0,
  stale: 0,
  unknown: 0,
  drift: 0,
  retired: 0,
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
            <td className="mono" style={{ wordBreak: 'break-all' }}>
              {row.type}
            </td>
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
                <td className="mono" style={{ wordBreak: 'break-all' }}>
                  {renderType(schema ?? { type: text(param.in) }, schemas)}
                </td>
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
              <Badge tone={code.startsWith('2') ? 'success' : 'warn'}>{code}</Badge>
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

/** 服务表格排序取值：数字列返回数字，其余返回字符串，与列上的 dataIndex/toSnakeCase 对齐 */
function serviceSortValue(row: ApiCatalogService, field: string): string | number {
  switch (field) {
    case 'key':
      return row.key
    case 'registrySvc':
    case 'registry_svc':
      return row.registrySvc ?? ''
    case 'total':
      return row.total
    case 'ok':
      return row.ok ?? 0
    case 'uncovered':
      return row.uncovered
    case 'stale':
      return row.stale
    case 'unknown':
      return row.unknown ?? 0
    case 'drift':
      return row.drift
    case 'retired':
      return row.retired
    case 'coverage':
      return row.total > 0 ? row.typed / row.total : 0
    case 'contract':
      return `/${row.key}/openapi.json ${row.error ?? ''}`
    default:
      return ''
  }
}

export function ApiApp() {
  const [overview, setOverview] = useState<ApiCatalogOverview | null>(null)
  const [statsState, setStatsState] = useState<{ key: string; data: ApiCatalogStats } | null>(null)
  const [page, setPage] = useState<ApiCatalogPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [rebuilding, setRebuilding] = useState(false)
  const [showServices, setShowServices] = useState(false)

  /** 服务 tab：空串代表全部服务 */
  const [svc, setSvc] = useState('')
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})
  const [columnSorts, setColumnSorts] = useState<ColumnSort[]>([])
  const [pageNo, setPageNo] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZE)
  const [reloadToken, setReloadToken] = useState(0)

  const [serviceFilters, setServiceFilters] = useState<ColumnFilterValues>({})
  const [serviceSorts, setServiceSorts] = useState<ColumnSort[]>([])

  const [detail, setDetail] = useState<ApiCatalogDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailPending, setDetailPending] = useState(false)

  // 列表、统计、详情各用独立序号：只有最后一次请求能写状态，互不打断。
  const pageSeq = useRef(0)
  const statsSeq = useRef(0)
  const detailSeq = useRef(0)
  /** 工具栏刷新是静默刷新：只转圈，不把整张表换成加载占位。 */
  const silentReloadRef = useRef(false)

  const onPick = useCallback(async (row: ApiCatalogRoute) => {
    const seq = ++detailSeq.current
    setDetailError(null)
    setDetail(null)
    setDetailPending(true)
    try {
      const next = await api.apiCatalog.detail(row.method, row.shape, row.svc)
      if (seq !== detailSeq.current) return
      setDetail(next)
    } catch (e) {
      if (seq !== detailSeq.current) return
      setDetailError(e instanceof ApiError ? e.message : String(e))
    } finally {
      if (seq === detailSeq.current) setDetailPending(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void api.apiCatalog
      .overview()
      .then((head) => {
        if (!cancelled) setOverview(head)
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof ApiError ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const applyKeyword = useCallback((value: string) => {
    setKeyword(value.trim())
    setPageNo(1)
  }, [])

  const clearKeyword = useCallback(() => {
    setKeywordInput('')
    setKeyword('')
    setPageNo(1)
  }, [])

  const catalogColumns: SpecColumn<ApiCatalogRoute>[] = useMemo(
    () => [
      {
        key: 'method',
        dataIndex: 'method',
        title: '方法',
        fitWidth: true,
        filter: { options: METHOD_OPTIONS, placeholder: '请求方法' },
        render: (value) => {
          const method = String(value)
          const tone =
            method === 'GET'
              ? 'success'
              : method === 'POST'
                ? 'accent'
                : method === 'DELETE'
                  ? 'danger'
                  : 'warn'
          return <Badge tone={tone}>{method}</Badge>
        },
      },
      {
        key: 'state',
        dataIndex: 'state',
        title: '状态',
        fitWidth: true,
        filter: { options: STATE_OPTIONS, required: true },
        render: (value) => {
          const meta = STATE_META[String(value)] ?? STATE_META.unknown
          return <Badge tone={KIT_TONE[meta.tone] ?? 'neutral'}>{meta.label}</Badge>
        },
      },
      {
        key: 'template',
        dataIndex: 'template',
        title: '路径',
        minWidth: 340,
        className: 'mono',
        filter: { placeholder: '路径包含…' },
        render: (value, row) => (
          <>
            <span style={{ wordBreak: 'break-all' }}>{String(value)}</span>
            {row.hitFields && row.hitFields.length > 0 && (
              <div className="catalog-summary">命中字段 {row.hitFields.join(' · ')}</div>
            )}
            {row.summary && <div className="catalog-summary">{row.summary}</div>}
          </>
        ),
      },
      {
        key: 'module',
        dataIndex: 'module',
        title: '模块',
        width: 126,
        className: 'mono',
        filter: { placeholder: '模块包含…' },
      },
      {
        key: 'accessPolicy',
        dataIndex: 'accessPolicy',
        title: '策略',
        width: 112,
        filter: { options: POLICY_OPTIONS },
        render: (value) =>
          value ? (
            <span title={String(value)}>{POLICY_LABEL[String(value)] ?? String(value)}</span>
          ) : (
            <span className="text-muted">—</span>
          ),
      },
      {
        key: 'source',
        dataIndex: 'source',
        title: '来源',
        width: 108,
        filter: { options: SOURCE_OPTIONS },
        render: (value) => (
          <span className={String(value) === 'typed' ? '' : 'text-muted'}>
            {SOURCE_LABEL[String(value)] ?? String(value)}
          </span>
        ),
      },
      {
        key: 'actions',
        title: '操作',
        width: 74,
        fixed: 'right',
        render: (_value, row) => (
          <Button
            size="xs"
            variant="ghost"
            onClick={(event) => {
              event.stopPropagation()
              void onPick(row)
            }}
          >
            详情
          </Button>
        ),
      },
    ],
    [onPick],
  )

  const sortFieldOf = useCallback(
    (key: string): string | undefined => {
      const column = catalogColumns.find((item) => String(item.key) === key)
      if (!column) return undefined
      const dataIndex = column.dataIndex
      if (dataIndex == null) return undefined
      const raw = Array.isArray(dataIndex) ? dataIndex.join('.') : String(dataIndex)
      return toSnakeCase(raw)
    },
    [catalogColumns],
  )

  const orderBy = useMemo(
    () => formatOrderByList(columnSorts, sortFieldOf, DEFAULT_ORDER_BY),
    [columnSorts, sortFieldOf],
  )

  const pageFilterParams = useMemo(
    () => specColumnFilterParams(catalogColumns, columnFilters),
    [catalogColumns, columnFilters],
  )
  const statsFilterParams = useMemo(() => {
    const next = { ...columnFilters }
    delete next.state
    return specColumnFilterParams(catalogColumns, next)
  }, [catalogColumns, columnFilters])

  const pageQuery = useMemo(
    () => ({
      svc: svc || undefined,
      keyword: keyword || undefined,
      ...pageFilterParams,
      orderBy,
      page: pageNo,
      pageSize,
    }),
    [svc, keyword, pageFilterParams, orderBy, pageNo, pageSize],
  )
  const statsQuery = useMemo(
    () => ({
      svc: svc || undefined,
      keyword: keyword || undefined,
      ...statsFilterParams,
    }),
    [svc, keyword, statsFilterParams],
  )
  const statsKey = useMemo(() => JSON.stringify(statsQuery), [statsQuery])
  const stats = statsState?.key === statsKey ? statsState.data : null

  useEffect(() => {
    let cancelled = false
    const seq = ++pageSeq.current
    const silent = silentReloadRef.current
    silentReloadRef.current = false
    setError(null)
    if (silent) setRefreshing(true)
    else setLoading(true)
    void api.apiCatalog
      .page(pageQuery)
      .then((next) => {
        if (!cancelled && seq === pageSeq.current) setPage(next)
      })
      .catch((e) => {
        if (!cancelled && seq === pageSeq.current) {
          setError(e instanceof ApiError ? e.message : String(e))
        }
      })
      .finally(() => {
        if (!cancelled && seq === pageSeq.current) {
          if (silent) setRefreshing(false)
          else setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [pageQuery, reloadToken])

  useEffect(() => {
    let cancelled = false
    const seq = ++statsSeq.current
    void api.apiCatalog
      .stats(statsQuery)
      .then((next) => {
        if (!cancelled && seq === statsSeq.current) setStatsState({ key: statsKey, data: next })
      })
      .catch(() => {
        // 统计卡失败不阻断列表：卡片回落到当前服务范围的无条件概览数字。
        if (!cancelled && seq === statsSeq.current) setStatsState(null)
      })
    return () => {
      cancelled = true
    }
  }, [statsQuery, statsKey, reloadToken])

  const reloadPage = useCallback(() => {
    silentReloadRef.current = true
    setReloadToken((value) => value + 1)
  }, [])

  const refreshSnapshot = useCallback(async () => {
    setRebuilding(true)
    try {
      const head = await api.apiCatalog.refresh()
      setOverview(head)
      setPageNo(1)
      silentReloadRef.current = false
      setReloadToken((value) => value + 1)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setRebuilding(false)
    }
  }, [])

  const closeDetail = useCallback(() => {
    detailSeq.current += 1
    setDetail(null)
    setDetailError(null)
    setDetailPending(false)
  }, [])

  const filterableColumns = useMemo(
    () => specFilterableColumns(catalogColumns).map((item) => item.column),
    [catalogColumns],
  )
  const activeFilterChips = useMemo(
    () => activeColumnFilters(filterableColumns, columnFilters),
    [filterableColumns, columnFilters],
  )

  const activeStateValues = useMemo(
    () => (columnFilters.state?.kind === 'enum' ? columnFilters.state.values : []),
    [columnFilters.state],
  )

  const toggleStateCard = useCallback((state: string | null) => {
    setColumnFilters((prev) => {
      const next = { ...prev }
      const current = prev.state?.kind === 'enum' ? prev.state.values : []
      if (state === null || (current.length === 1 && current[0] === state)) {
        delete next.state
      } else {
        next.state = { kind: 'enum', values: [state] }
      }
      return next
    })
    setPageNo(1)
  }, [])

  const clearColumnFilter = useCallback((key: string) => {
    setColumnFilters((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    setPageNo(1)
  }, [])

  const handleColumnFiltersChange = useCallback((next: ColumnFilterValues) => {
    setColumnFilters(next)
    setPageNo(1)
  }, [])

  const handleSortsChange = useCallback(
    (next: SpecSort[]) => {
      const toColumnKey = (field: string) =>
        catalogColumns.find(
          (column) => sortFieldOf(String(column.key)) === field || String(column.key) === field,
        )?.key ?? field
      setColumnSorts(
        next.map((item) => ({
          key: String(toColumnKey(item.field)),
          direction: item.dir,
        })),
      )
      setPageNo(1)
    },
    [catalogColumns, sortFieldOf],
  )

  const canReset =
    keywordInput.trim() !== '' ||
    keyword !== '' ||
    activeFilterChips.length > 0 ||
    columnSorts.length > 0

  const resetFilters = useCallback(() => {
    setKeywordInput('')
    setKeyword('')
    setColumnFilters({})
    setColumnSorts([])
    setPageNo(1)
  }, [])

  const serviceColumns: SpecColumn<ApiCatalogService>[] = useMemo(
    () => [
      {
        key: 'key',
        dataIndex: 'key',
        title: '服务',
        width: 108,
        fixed: 'left',
        className: 'mono',
        filter: { required: true, placeholder: '服务名包含…' },
      },
      {
        key: 'registrySvc',
        dataIndex: 'registrySvc',
        title: '登记归属',
        width: 118,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: { required: false, placeholder: '登记服务名' },
        render: (value) => (value ? String(value) : <span className="text-muted">—</span>),
      },
      {
        key: 'total',
        dataIndex: 'total',
        title: '接口',
        width: 88,
        align: 'right',
        className: 'mono',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (value, row) =>
          row.reachable ? String(value) : <span className="text-danger">拉取失败</span>,
      },
      {
        key: 'ok',
        dataIndex: 'ok',
        title: '已登记',
        width: 96,
        align: 'right',
        className: 'mono',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (value) =>
          Number(value ?? 0) > 0 ? (
            <span>{String(value)}</span>
          ) : (
            <span className="text-muted">0</span>
          ),
      },
      {
        key: 'uncovered',
        dataIndex: 'uncovered',
        title: '权限欠账',
        width: 116,
        align: 'right',
        className: 'mono',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (value) =>
          Number(value) > 0 ? (
            <Badge tone="danger">{String(value)}</Badge>
          ) : (
            <span className="text-muted">0</span>
          ),
      },
      {
        key: 'stale',
        dataIndex: 'stale',
        title: '失效声明',
        width: 116,
        align: 'right',
        className: 'mono',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (value) =>
          Number(value) > 0 ? (
            <Badge tone="warn">{String(value)}</Badge>
          ) : (
            <span className="text-muted">0</span>
          ),
      },
      {
        key: 'unknown',
        dataIndex: 'unknown',
        title: '未对账',
        width: 96,
        align: 'right',
        className: 'mono',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (value) =>
          Number(value ?? 0) > 0 ? (
            <span>{String(value)}</span>
          ) : (
            <span className="text-muted">0</span>
          ),
      },
      {
        key: 'drift',
        dataIndex: 'drift',
        title: '注解漂移',
        width: 116,
        align: 'right',
        className: 'mono',
        filter: { type: 'number', required: true, placeholder: '条数' },
        render: (value) =>
          Number(value) > 0 ? (
            <Badge tone="danger">{String(value)}</Badge>
          ) : (
            <span className="text-muted">0</span>
          ),
      },
      {
        key: 'coverage',
        dataIndex: 'coverage',
        title: 'schema 覆盖',
        width: 128,
        filter: { type: 'number', required: true, placeholder: '%' },
        render: (_v, row) => {
          const ratio = row.total > 0 ? row.typed / row.total : 0
          return (
            <div className="mono">
              {(ratio * 100).toFixed(1)}%
              <div className="catalog-bar">
                <span style={{ width: `${Math.round(ratio * 100)}%` }} />
              </div>
            </div>
          )
        },
      },
      {
        key: 'contract',
        dataIndex: 'contract',
        title: '契约',
        minWidth: 150,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: { required: false, placeholder: '契约路径或错误' },
        render: (_v, row) => (
          <>
            {`/${row.key}/openapi.json`}
            {row.error && <div className="text-danger">{row.error}</div>}
          </>
        ),
      },
    ],
    [],
  )

  const serviceFiltered = useMemo(
    () =>
      filterSpecRows(overview?.services ?? [], serviceColumns, serviceFilters, (item, key) => {
        if (key === 'coverage') return item.total > 0 ? (item.typed / item.total) * 100 : 0
        if (key === 'contract') return `/${item.key}/openapi.json ${item.error ?? ''}`
        return (item as unknown as Record<string, unknown>)[key]
      }),
    [overview, serviceColumns, serviceFilters],
  )

  const serviceRows = useMemo(() => {
    const rows = [...serviceFiltered]
    if (serviceSorts.length === 0) return rows
    rows.sort((left, right) => {
      for (const sort of serviceSorts) {
        const a = serviceSortValue(left, sort.key)
        const b = serviceSortValue(right, sort.key)
        const ordering =
          typeof a === 'number' && typeof b === 'number'
            ? a - b
            : String(a).localeCompare(String(b), 'zh-CN')
        if (ordering !== 0) return sort.direction === 'desc' ? -ordering : ordering
      }
      return left.key.localeCompare(right.key)
    })
    return rows
  }, [serviceFiltered, serviceSorts])

  const serviceSortFieldOf = useCallback(
    (key: string): string | undefined => {
      const column = serviceColumns.find((item) => String(item.key) === key)
      if (!column) return undefined
      const dataIndex = column.dataIndex
      if (dataIndex == null) return undefined
      const raw = Array.isArray(dataIndex) ? dataIndex.join('.') : String(dataIndex)
      return toSnakeCase(raw)
    },
    [serviceColumns],
  )

  const serviceTabItems = useMemo(() => {
    const items = [
      {
        key: '',
        label: overview ? `全部（${overview.total}）` : '全部',
      },
    ]
    for (const service of overview?.services ?? []) {
      items.push({
        key: service.key,
        label: `${service.key}（${service.total}）`,
      })
    }
    return items
  }, [overview])

  /** 当前服务范围（无条件）的概览数字：统计卡分母与 stats 返回前的回落值。 */
  const scopeFallback = useMemo<ApiCatalogStats>(() => {
    if (!overview) return EMPTY_STATS
    if (svc) {
      const service = overview.services.find((item) => item.key === svc)
      if (service) {
        return {
          total: service.total,
          typed: service.typed,
          ok: service.ok ?? 0,
          uncovered: service.uncovered,
          stale: service.stale,
          unknown: service.unknown ?? 0,
          drift: service.drift,
          retired: service.retired,
        }
      }
      return EMPTY_STATS
    }
    return {
      total: overview.total,
      typed: overview.typed,
      ok: overview.ok ?? 0,
      uncovered: overview.uncovered,
      stale: overview.stale,
      unknown: overview.unknown ?? 0,
      drift: overview.drift,
      retired: overview.retired,
    }
  }, [overview, svc])

  const statData = stats ?? scopeFallback
  const denominator = scopeFallback.total
  const coveragePct = statData.total > 0 ? (statData.typed / statData.total) * 100 : 0
  const hasNonStateFilter = keyword !== '' || Object.keys(statsFilterParams).length > 0

  const filterToolbar = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex min-w-0 flex-initial items-center gap-2 overflow-x-auto">
          <SearchInput
            value={keywordInput}
            onChange={setKeywordInput}
            onEnter={(value) => applyKeyword(value ?? keywordInput)}
            onEscape={clearKeyword}
            placeholder="搜路径 / 标识 / 摘要 / 标签 / 字段名"
            ariaLabel="按关键字搜索接口目录"
            className="w-[300px] shrink-0"
          />

          {/* 列筛选胶囊：列被列设置隐藏后入口没了，这里仍能一步清掉 */}
          {activeFilterChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => clearColumnFilter(chip.key)}
              title={`清除筛选：${chip.label}`}
              aria-label={`清除筛选：${chip.label}`}
              className="inline-flex max-w-[220px] shrink-0 items-center gap-1 rounded-full border border-accent/30 bg-accent-soft px-2 py-0.5 text-[11px] text-accent-strong transition-colors hover:border-accent/50"
            >
              <span className="truncate">{chip.label}</span>
              <X size={10} className="shrink-0 opacity-60" />
            </button>
          ))}

          {/* 排序胶囊：按点击顺序展示多字段排序，每枚 X 只移除自身 */}
          {columnSorts.map((sort) => {
            const label =
              typeof catalogColumns.find((column) => String(column.key) === sort.key)?.title === 'string'
                ? (catalogColumns.find((column) => String(column.key) === sort.key)?.title as string)
                : sort.key
            return (
              <button
                key={`sort-${sort.key}`}
                type="button"
                onClick={() => {
                  setColumnSorts((prev) => prev.filter((item) => item.key !== sort.key))
                  setPageNo(1)
                }}
                title={`清除排序：${label}`}
                aria-label={`清除排序：${label}`}
                className="inline-flex max-w-[220px] shrink-0 items-center gap-1 rounded-full border border-accent/30 bg-accent-soft px-2 py-0.5 text-[11px] text-accent-strong transition-colors hover:border-accent/50"
              >
                {sort.direction === 'asc' ? (
                  <ArrowUp size={10} className="shrink-0" />
                ) : (
                  <ArrowDown size={10} className="shrink-0" />
                )}
                <span className="truncate">
                  {label} {sort.direction === 'asc' ? '升序' : '降序'}
                </span>
                <X size={10} className="shrink-0 opacity-60" />
              </button>
            )
          })}
        </div>

        <ResetFiltersButton disabled={!canReset} onReset={resetFilters} />
      </div>
    </>
  )

  return (
    <div className="pane flex h-full min-h-0 flex-col overflow-hidden">
      <div className="pane-head shrink-0">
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
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setShowServices(true)}
            disabled={!overview}
          >
            服务概况
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<IconRefresh size={14} />}
            loading={rebuilding}
            onClick={() => void refreshSnapshot()}
            disabled={rebuilding || loading}
          >
            {rebuilding ? '重建中…' : '重建快照'}
          </Button>
        </div>
      </div>

      {/* 服务范围 tab 置顶：替代原来的「全部服务」下拉 */}
      <TabBar
        items={serviceTabItems}
        value={svc}
        onChange={(next) => {
          setSvc(next)
          setPageNo(1)
        }}
        ariaLabel="按服务筛选接口"
        className="mb-3"
      />

      {/* 统计卡：恒定 8 张，宽屏排成单行；容器查询保证窗口变窄时才降列，不把卡片挤成两行 */}
      {overview && (
        <div className="@container shrink-0">
          <StatCardRow
            storageKey="uiam-api-catalog"
            title="对账概览"
            cols="grid-cols-2 @[680px]:grid-cols-4 @[1240px]:grid-cols-8"
          >
            <StatCard
              label="接口总数"
              value={statData.total}
              denominator={statData.total !== denominator ? denominator : undefined}
              footer={hasNonStateFilter ? '当前筛选' : '现存接口'}
              active={activeStateValues.length === 0}
              onPress={() => toggleStateCard(null)}
            />
            <StatCard
              label={STATE_META.ok.label}
              value={statData.ok}
              denominator={denominator}
              accent="success"
              footer="代码与登记一致"
              active={activeStateValues.length === 1 && activeStateValues[0] === 'ok'}
              onPress={() => toggleStateCard('ok')}
            />
            <StatCard
              label="权限欠账"
              value={statData.uncovered}
              denominator={denominator}
              accent="danger"
              footer="待补权限登记"
              active={activeStateValues.length === 1 && activeStateValues[0] === 'uncovered'}
              onPress={() => toggleStateCard('uncovered')}
            />
            <StatCard
              label="失效声明"
              value={statData.stale}
              denominator={denominator}
              accent="warn"
              footer="登记有、代码无"
              active={activeStateValues.length === 1 && activeStateValues[0] === 'stale'}
              onPress={() => toggleStateCard('stale')}
            />
            <StatCard
              label="注解漂移"
              value={statData.drift}
              denominator={denominator}
              accent="danger"
              footer="注解有、路由无"
              active={activeStateValues.length === 1 && activeStateValues[0] === 'drift'}
              onPress={() => toggleStateCard('drift')}
            />
            <StatCard
              label={STATE_META.unknown.label}
              value={statData.unknown}
              denominator={denominator}
              footer="登记表未拉取"
              active={activeStateValues.length === 1 && activeStateValues[0] === 'unknown'}
              onPress={() => toggleStateCard('unknown')}
            />
            <StatCard
              label={STATE_META.retired.label}
              value={statData.retired}
              denominator={denominator}
              footer="历史墓碑可查"
              active={activeStateValues.length === 1 && activeStateValues[0] === 'retired'}
              onPress={() => toggleStateCard('retired')}
            />
            <StatCard
              label="schema 覆盖"
              value={coveragePct.toFixed(1)}
              suffix="%"
              footer={`${statData.typed} / ${statData.total} 有 schema`}
            />
          </StatCardRow>
        </div>
      )}

      {/* 六种状态只用颜色和 tooltip 讲不清；图例压成一行，详细释义在 title 里 */}
      {overview && (
        <div className="catalog-legend" aria-label="状态说明">
          {Object.entries(STATE_META).map(([key, meta]) => (
            <span key={key} className={`catalog-legend-item tone-${meta.tone}`} title={meta.hint}>
              <i />
              <b>{meta.label}</b>
            </span>
          ))}
        </div>
      )}

      {overview?.registryError && (
        <div className="catalog-warn shrink-0">
          权限登记表本次没拉到：<span className="mono">{overview.registryError}</span> ·
          三态全部显示为「未对账」，修好 <span className="mono">[api.adm]</span> 后点「重建快照」
        </div>
      )}

      {overview && overview.services.some((item) => !item.reachable) && (
        <div className="catalog-warn shrink-0">
          以下服务契约拉取失败（窗口里只显示拿到的部分）：
          {overview.services
            .filter((item) => !item.reachable)
            .map((item) => (
              <span key={item.key} className="mono ml-1">
                {item.key}：{item.error}
              </span>
            ))}
        </div>
      )}

      {error && <div className="catalog-warn tone-danger shrink-0">{error}</div>}

      <section
        aria-label="接口目录表格"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-panel"
      >
        <SpecTable<ApiCatalogRoute>
          pageKey="uiam.api.catalog"
          columns={catalogColumns}
          toolbarLeft={filterToolbar}
          toolbarRow="panel"
          fill
          minWidth={1040}
          dataSource={page?.rows ?? []}
          rowKey={(row) => `${row.svc}:${row.operationId}`}
          loading={loading}
          refreshing={refreshing || loading}
          onReload={reloadPage}
          sortable
          sorts={columnSorts
            .map((sort) => ({ field: sortFieldOf(sort.key) ?? '', dir: sort.direction }))
            .filter((item) => item.field !== '')}
          onSortsChange={handleSortsChange}
          columnFilters={columnFilters}
          onColumnFiltersChange={handleColumnFiltersChange}
          showActiveFilterChips={false}
          autoSelect={false}
          autoExport={false}
          pagination={{
            current: pageNo,
            pageSize,
            total: page?.total ?? 0,
            showSizeChanger: true,
            onChange: (nextPage, nextSize) => {
              if (nextSize !== pageSize) {
                setPageSize(nextSize)
                setPageNo(1)
                return
              }
              setPageNo(nextPage)
            },
          }}
          onRow={(record) => ({
            onClick: () => void onPick(record),
            style: { cursor: 'pointer' },
          })}
          locale={{
            emptyText: (
              <EmptyState
                title="没有匹配的接口"
                description="换个关键字或放宽筛选条件再试。"
              />
            ),
          }}
        />
      </section>

      {/* 详情抽屉：展示单条契约的参数、请求体、响应与 OpenAPI 原文 */}
      <Drawer
        open={detail !== null || detailError !== null || detailPending}
        onClose={closeDetail}
        title={detail ? detail.operationId : '接口详情'}
        subtitle={
          detail
            ? `${detail.svc} · ${detail.template} · ${STATE_META[detail.state]?.label ?? detail.state}`
            : undefined
        }
        width={800}
      >
        {detailPending && <div className="catalog-loading">正在拉这份契约…</div>}
        {detailError && <div className="catalog-warn tone-danger">{detailError}</div>}
        {detail && <DetailBody detail={detail} />}
      </Drawer>

      {/* 服务概况：独立抽屉，给辅助表足够高度，不再和主表抢版面 */}
      <Drawer
        open={showServices}
        onClose={() => setShowServices(false)}
        title="服务概况"
        subtitle={
          overview
            ? `${overview.services.length} 个服务 · 点一行切到该服务查看接口`
            : undefined
        }
        width={1240}
      >
        {overview && (
          <div className="flex h-full min-h-0 flex-col p-3">
            <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-panel">
              <SpecTable<ApiCatalogService>
                pageKey="uiam.api.services"
                columns={serviceColumns}
                dataSource={serviceRows}
                rowKey="key"
                fill
                toolbarRow="panel"
                minWidth={980}
                columnFilters={serviceFilters}
                onColumnFiltersChange={setServiceFilters}
                sorts={serviceSorts.map((sort) => ({
                  field: serviceSortFieldOf(sort.key) ?? sort.key,
                  dir: sort.direction,
                }))}
                onSortsChange={(next) => {
                  const toColumnKey = (field: string) =>
                    String(
                      serviceColumns.find(
                        (column) => serviceSortFieldOf(String(column.key)) === field,
                      )?.key ?? field,
                    )
                  setServiceSorts(
                    next.map((item) => ({
                      key: toColumnKey(item.field),
                      direction: item.dir,
                    })),
                  )
                }}
                onRow={(record) => ({
                  onClick: () => {
                    setSvc(record.key)
                    setPageNo(1)
                    setShowServices(false)
                  },
                  style: { cursor: 'pointer' },
                })}
              />
            </section>
          </div>
        )}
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
    <Button
      size="xs"
      variant="secondary"
      onClick={copy}
      title={text}
      icon={copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
    >
      {copied ? '已复制' : label}
    </Button>
  )
}
