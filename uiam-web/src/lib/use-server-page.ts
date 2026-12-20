/**
 * 服务端分页取数：一条 hook 走 `/{entity}/search/page`。
 *
 * ## 为什么要有它
 *
 * 表格自己 slice 是本地的：一次把整表拉回来，筛选只在当页生效，工具栏却显示服务端
 * 的总数——那个数字是假的，页码也是假的。列表一律服务端分页，条件由后端算，
 * 这里只负责「把参数发出去、把一页结果和总数接回来」。
 *
 * ## `query` 的写法
 *
 * 全局参数由调用方填：`_page`、`_size`、`_orderBy`（`字段:asc,字段2:desc`）。
 * 业务条件用**数据库列名**（`gateway_id` 而不是 `gatewayId`）——`search/page` 由
 * `SearchParams::from_query` 解析列名，和 `/list` 那套 DTO 的 camelCase 不是一回事。
 * 列筛选参数由母版 `specColumnFilterParams` 生成，直接展开进 `query` 即可。
 *
 * ## 依赖
 *
 * `query` 每次渲染都是新对象，所以按它的 JSON 文本做依赖键：调用方不必自己
 * `useMemo`，只要传一份「这一页真正需要的参数」。
 */
import { useEffect, useState } from 'react'
import { ApiError, searchPage, type PageQuery } from './api'

export interface ServerPage<T> {
  rows: T[]
  total: number
  loading: boolean
  error: string | null
}

export function useServerPage<T>(path: string, query: PageQuery, reloadKey = 0): ServerPage<T> {
  const [rows, setRows] = useState<T[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const key = JSON.stringify(query)

  useEffect(() => {
    let alive = true
    setLoading(true)
    searchPage<T>(path, JSON.parse(key) as PageQuery)
      .then((rx) => {
        if (!alive) return
        setRows(rx.list)
        setTotal(rx.total)
        setError(null)
      })
      .catch((e) => {
        if (!alive) return
        // 取数失败时清空当页：留着上一页的旧行会让人以为「这页就这些」
        setRows([])
        setTotal(0)
        setError(e instanceof ApiError ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [path, key, reloadKey])

  return { rows, total, loading, error }
}
