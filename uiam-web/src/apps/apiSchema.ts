/**
 * 把 OpenAPI 的 schema 节点读成「可扫的字段行」。
 *
 * 详情抽屉原来是把 `parameters` / `requestBody` / `responses` 原样 `JSON.stringify`
 * 塞进 `<pre>`：字段要自己在大括号里找，`$ref` 直接显示成字符串，比 Swagger 还难用。
 * 这里只做一件事——把 `$ref` 就地展开成字段路径表，让「这个接口收什么、回什么」
 * 一眼能看到。
 *
 * 只解析 `components.schemas` 内的 `$ref`（框架把引用闭包随详情一起下发）；
 * `allOf` 按合并处理（utoipa 用它表达「可空引用」），`oneOf`/`anyOf` 只列备选名。
 */

export type JsonObject = Record<string, unknown>

export interface FieldRow {
  /** 字段路径，嵌套时是 `org.name` */
  name: string
  /** 缩进层级，0 为顶层字段 */
  depth: number
  /** 渲染后的类型，如 `string`、`array<OrgVo>`、`enum(3)` */
  type: string
  required: boolean
  description?: string
  deprecated: boolean
}

export interface SchemaSummary {
  /** 顶层是 `$ref` 时给出名字，否则为 `inline` */
  name: string
  rows: FieldRow[]
  /** 没有字段可列时的说明（自由对象、纯标量等） */
  note?: string
}

const REF_PREFIX = '#/components/schemas/'

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null
}

/** `#/components/schemas/UserVo` → `UserVo`；不是本文档引用时返回 `null` */
export function refName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.startsWith(REF_PREFIX) ? value.slice(REF_PREFIX.length) : ''
  return name && !name.includes('/') ? name : null
}

function lookup(schemas: JsonObject, name: string): JsonObject | null {
  return asObject(schemas[name])
}

/** 合并 `allOf`：utoipa 用它表达「引用 + 可空」，合并后字段才完整 */
function mergeAllOf(schema: JsonObject, schemas: JsonObject, depth: number): JsonObject {
  const branches = schema.allOf
  if (!Array.isArray(branches) || depth > 6) return schema
  const properties: JsonObject = {}
  const required = new Set<string>()
  let nullable = schema.nullable === true
  for (const branch of branches) {
    const node = resolve(asObject(branch), schemas, depth + 1)
    if (!node) continue
    const merged = mergeAllOf(node, schemas, depth + 1)
    const props = asObject(merged.properties)
    if (props) Object.assign(properties, props)
    if (Array.isArray(merged.required)) {
      for (const key of merged.required) if (typeof key === 'string') required.add(key)
    }
    if (merged.nullable === true) nullable = true
  }
  return { ...schema, properties, required: [...required], ...(nullable ? { nullable } : {}) }
}

/** 沿 `$ref` 展开一层（引用套引用时继续），带环保护 */
export function resolve(schema: JsonObject | null, schemas: JsonObject, depth = 0): JsonObject | null {
  if (!schema || depth > 6) return schema
  const name = refName(schema.$ref)
  if (!name) return schema
  const target = lookup(schemas, name)
  if (!target) return schema
  const merged = mergeAllOf(target, schemas, depth)
  return { ...merged, __ref: name }
}

/** OpenAPI 3.1 把可空写成 `type: ["string", "null"]`，老写法是 `nullable: true`；两种都认 */
function typeNames(schema: JsonObject): string[] {
  const raw = schema.type
  if (typeof raw === 'string') return [raw]
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string')
  return []
}

function isNullable(schema: JsonObject): boolean {
  return schema.nullable === true || typeNames(schema).includes('null')
}

function nonNullTypes(schema: JsonObject): string[] {
  return typeNames(schema).filter((item) => item !== 'null')
}

function isObjectLike(schema: JsonObject): boolean {
  return !!asObject(schema.properties) || Array.isArray(schema.allOf)
}

/** 单值类型文案：不用展开成字段时走这里 */
export function renderType(schema: JsonObject | null, schemas: JsonObject, depth = 0): string {
  if (!schema) return '—'
  const name = refName(schema.$ref)
  const resolved = resolve(schema, schemas, depth) ?? schema
  const types = nonNullTypes(resolved)

  if (types.includes('array') || resolved.items) {
    const items = asObject(resolved.items)
    const body = `array<${items ? renderType(items, schemas, depth + 1) : '—'}>`
    return isNullable(resolved) ? `${body}?` : body
  }
  if (Array.isArray(resolved.enum)) {
    const body = `enum(${resolved.enum.length})`
    return isNullable(resolved) ? `${body}?` : body
  }
  if (Array.isArray(resolved.oneOf) || Array.isArray(resolved.anyOf)) {
    const branches = (resolved.oneOf ?? resolved.anyOf) as unknown[]
    let nullable = isNullable(resolved)
    const names = branches.flatMap((branch) => {
      const item = asObject(branch)
      if (!item) return []
      const branchTypes = nonNullTypes(item)
      if (branchTypes.length === 0 && isNullable(item)) {
        nullable = true
        return []
      }
      const rendered = refName(item.$ref) ?? renderType(item, schemas, depth + 1)
      return rendered && rendered !== '—' ? [rendered] : []
    })
    if (names.length === 0) return 'union'
    const body = names.join(' | ')
    return nullable ? `${body}?` : body
  }
  const base = name ?? (types.length > 0 ? types.join(' | ') : 'any')
  return isNullable(resolved) ? `${base}?` : base
}

function enumNote(schema: JsonObject): string | undefined {
  const values = Array.isArray(schema.enum) ? schema.enum : null
  if (!values || values.length === 0) return undefined
  const shown = values.slice(0, 8).map((value) => JSON.stringify(value))
  return `可选值：${shown.join(' / ')}${values.length > shown.length ? ` …（共 ${values.length} 个）` : ''}`
}

function collect(
  schema: JsonObject,
  schemas: JsonObject,
  prefix: string,
  depth: number,
  maxDepth: number,
  out: FieldRow[],
) {
  const node = resolve(schema, schemas) ?? schema
  const properties = asObject(node.properties)

  if (!properties) {
    if (depth === 0) return
    return
  }

  const required = new Set<string>()
  if (Array.isArray(node.required)) {
    for (const key of node.required) if (typeof key === 'string') required.add(key)
  }

  for (const [key, raw] of Object.entries(properties)) {
    const child = asObject(raw)
    if (!child) continue
    const name = prefix ? `${prefix}.${key}` : key
    const childResolved = resolve(child, schemas) ?? child
    const type = renderType(child, schemas)
    const description = [
      typeof childResolved.description === 'string' ? childResolved.description : undefined,
      enumNote(childResolved),
    ]
      .filter(Boolean)
      .join(' · ')
    out.push({
      name,
      depth,
      type,
      required: required.has(key),
      description: description || undefined,
      deprecated: childResolved.deprecated === true,
    })

    const isArray = nonNullTypes(childResolved).includes('array') || !!childResolved.items
    const nested = isArray ? asObject(childResolved.items) : childResolved
    const nestedResolved = nested ? (resolve(nested, schemas) ?? nested) : null
    if (depth + 1 <= maxDepth && nestedResolved && isObjectLike(nestedResolved)) {
      collect(nestedResolved, schemas, name, depth + 1, maxDepth, out)
    }
  }
}

/**
 * 把一个 schema 铺成字段行。
 *
 * `maxDepth` 是展开层数：顶层 0，默认展开到第 2 层（`org.name` 这一级）。
 * 更深的嵌套用类型名收尾——再往里铺，抽屉就变成打印整份文档了。
 */
export function flattenSchema(
  schema: unknown,
  schemas: JsonObject,
  maxDepth = 2,
): SchemaSummary {
  const node = asObject(schema)
  if (!node) return { name: 'inline', rows: [], note: '没有 schema' }

  const name = refName(node.$ref) ?? 'inline'
  const resolved = resolve(node, schemas) ?? node

  if (Array.isArray(resolved.enum)) {
    return { name, rows: [], note: enumNote(resolved) ?? '枚举' }
  }
  const isArray = nonNullTypes(resolved).includes('array') || !!resolved.items
  const target = isArray ? (asObject(resolved.items) ?? null) : resolved
  const targetResolved = target ? (resolve(target, schemas) ?? target) : null

  if (!targetResolved || !isObjectLike(targetResolved)) {
    if (targetResolved && nonNullTypes(targetResolved).includes('object')) {
      return { name, rows: [], note: '自由结构（未声明字段）' }
    }
    return { name, rows: [], note: `标量：${renderType(target ?? resolved, schemas)}` }
  }

  const rows: FieldRow[] = []
  collect(targetResolved, schemas, '', 0, maxDepth, rows)
  if (rows.length === 0) {
    return { name, rows, note: '自由结构（未声明字段）' }
  }
  return { name, rows }
}

/** 取 `content` 里首个 JSON 媒体类型的 schema，没有 `application/json` 时退第一个 */
export function jsonContentSchema(content: unknown): JsonObject | null {
  const map = asObject(content)
  if (!map) return null
  const preferred = asObject(map['application/json']) ?? asObject(Object.values(map)[0])
  return asObject(preferred?.schema)
}
