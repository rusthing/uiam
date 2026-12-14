/**
 * 通知中心大窗：分类 / 未读筛选、搜索、分页加载、详情与键盘操作。
 * 列表数据优先复用全局最近记录，翻页和筛选才请求服务端。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../components/ui'
import { myMessages, useMyMessages, type MyMessage, type MyMessageKind } from '../lib/myMessages'
import { NotificationDetail } from './NotificationDetail'
import { MessageKindIcon, NotificationRow } from './MessageFeed'

type Filter = 'all' | MyMessageKind

const PAGE_SIZE = 20
const OPEN_EVENT = 'uiam:open-notification-center'

/** 任意 widget / 顶栏入口都能打开同一扇通知大窗。 */
export function openNotificationWindow() {
  window.dispatchEvent(new Event(OPEN_EVENT))
}

/** 挂在桌面外壳常驻一次，避免每个入口各维护一份开关。 */
export function NotificationWindowHost() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onOpen = () => setOpen(true)
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_EVENT, onOpen)
  }, [])
  return <NotificationWindow open={open} onClose={() => setOpen(false)} />
}

export function NotificationWindow({ open, onClose }: { open: boolean; onClose: () => void }) {
  const state = useMyMessages()
  const [filter, setFilter] = useState<Filter>('all')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [remoteItems, setRemoteItems] = useState<MyMessage[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [endReached, setEndReached] = useState(false)
  const knownIds = useRef(new Set<string>())
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const requestSeq = useRef(0)
  const unread = state.summary.unreadTotal
  const filterUnread = filter === 'message'
    ? state.summary.unreadMessage
    : filter === 'alarm'
      ? state.summary.unreadAlarm
      : unread

  const baseItems = useMemo(() => {
    const merged = [...remoteItems, ...state.lists.message, ...state.lists.alarm]
    const map = new Map<string, MyMessage>()
    for (const item of merged) {
      const previous = map.get(item.targetId)
      // 最近列表负责刷新正文等字段；已读是单向状态，任一副本为已读就不能被旧分页快照覆盖。
      map.set(item.targetId, previous ? { ...item, read: previous.read || item.read } : item)
    }
    return [...map.values()].sort((a, b) => Number(b.receiveMs) - Number(a.receiveMs))
  }, [state.lists, remoteItems])

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return baseItems.filter((item) => {
      if (filter !== 'all' && item.kind !== filter) return false
      if (unreadOnly && item.read) return false
      if (q && !`${item.title} ${item.content} ${item.eventCode}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [baseItems, filter, unreadOnly, query])

  const selected = visibleItems.find((item) => item.targetId === selectedId)
    ?? baseItems.find((item) => item.targetId === selectedId)
    ?? null

  const loadPage = useCallback(async (nextPage: number, append: boolean) => {
    const seq = ++requestSeq.current
    if (append) setLoadingMore(true)
    else setLoading(true)
    setError('')
    if (!append) {
      knownIds.current = new Set()
      setEndReached(false)
    }
    const mergeItems = (incoming: MyMessage[]) => {
      let added = 0
      for (const item of incoming) {
        if (!knownIds.current.has(item.targetId)) {
          knownIds.current.add(item.targetId)
          added += 1
        }
      }
      if (append && added === 0) setEndReached(true)
      setRemoteItems((old) => {
        const map = new Map((append ? old : []).map((item) => [item.targetId, item]))
        for (const item of incoming) if (!map.has(item.targetId)) map.set(item.targetId, item)
        return [...map.values()]
      })
    }
    try {
      if (filter === 'all') {
        const [messagePage, alarmPage] = await Promise.all([
          myMessages.queryPage({ kind: 'message', unreadOnly, pageNum: nextPage, pageSize: PAGE_SIZE }),
          myMessages.queryPage({ kind: 'alarm', unreadOnly, pageNum: nextPage, pageSize: PAGE_SIZE }),
        ])
        if (seq !== requestSeq.current) return
        mergeItems([...messagePage.list, ...alarmPage.list])
        setTotal(messagePage.total + alarmPage.total)
      } else {
        const result = await myMessages.queryPage({ kind: filter, unreadOnly, pageNum: nextPage, pageSize: PAGE_SIZE })
        if (seq !== requestSeq.current) return
        mergeItems(result.list)
        setTotal(result.total)
      }
      setPage(nextPage)
    } catch (reason) {
      if (seq === requestSeq.current) setError(reason instanceof Error ? reason.message : '通知加载失败')
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [filter, unreadOnly])

  useEffect(() => {
    if (!open) return
    setSelectedId(null)
    setQuery('')
    setFilter('all')
    setUnreadOnly(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    const restore = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const raf = requestAnimationFrame(() => searchRef.current?.focus())
    return () => {
      cancelAnimationFrame(raf)
      document.body.style.overflow = previousOverflow
      restore?.focus()
    }
  }, [open])

  useEffect(() => {
    if (open) void loadPage(1, false)
  }, [open, loadPage])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (selected) setSelectedId(null)
        else onClose()
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const nodes = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((node) => node.offsetParent !== null)
      if (!nodes.length) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose, selected])

  if (!open) return null

  const openItem = async (item: MyMessage) => {
    setSelectedId(item.targetId)
    if (item.read) return
    // 先就地更新分页快照，否则切到较早记录时详情仍显示未读，且刷新会把它留在未读筛选里。
    setRemoteItems((old) => old.map((value) => (
      value.targetId === item.targetId ? { ...value, read: true } : value
    )))
    try {
      await myMessages.markRead(item.kind, item.targetId, true)
    } catch (reason) {
      setRemoteItems((old) => old.map((value) => (
        value.targetId === item.targetId ? { ...value, read: false } : value
      )))
      setError(reason instanceof Error ? reason.message : '标记已读失败')
    }
  }

  const markAll = async () => {
    if (!filterUnread || actionBusy) return
    setActionBusy(true)
    setError('')
    const previousRemote = remoteItems
    setRemoteItems((old) => old.map((item) => (
      filter === 'all' || item.kind === filter ? { ...item, read: true } : item
    )))
    try {
      await myMessages.markAllRead(filter === 'all' ? undefined : filter)
      await myMessages.refresh()
    } catch (reason) {
      setRemoteItems(previousRemote)
      setError(reason instanceof Error ? reason.message : '全部已读失败')
    } finally {
      setActionBusy(false)
    }
  }

  const hasMore = !endReached && remoteItems.length < total && !query.trim()

  return createPortal(
    <div className="nc-window-layer">
      <div className="nc-window-scrim" onClick={onClose} aria-hidden="true" />
      <section
        ref={dialogRef}
        className="nc-window"
        role="dialog"
        aria-modal="true"
        aria-label="通知中心"
        tabIndex={-1}
      >
        <header className="nc-window-head">
          <div className="nc-window-title">
            <span className="nc-window-mark"><MessageKindIcon kind="message" size={19} /></span>
            <div>
              <h2>通知中心</h2>
              <p>{unread ? `${unread} 条未读，消息与报警统一收录` : '全部已读，消息与报警统一收录'}</p>
            </div>
          </div>
          <div className="nc-window-actions">
            <button className="nc-btn nc-btn-quiet" onClick={() => void markAll()} disabled={!filterUnread || actionBusy}>
              {actionBusy ? '处理中…' : '全部已读'}
            </button>
            <button className="nc-icon-btn" onClick={onClose} aria-label="关闭通知中心" title="关闭（Esc）">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </header>

        <div className="nc-window-toolbar">
          <div className="nc-segment" role="tablist" aria-label="通知分类">
            {([
              ['all', '全部', unread],
              ['message', '消息', state.summary.unreadMessage],
              ['alarm', '报警', state.summary.unreadAlarm],
            ] as Array<[Filter, string, number]>).map(([id, label, count]) => (
              <button
                key={id}
                role="tab"
                aria-selected={filter === id}
                className={cx(filter === id && 'on', id === 'alarm' && count > 0 && 'has-count')}
                onClick={() => setFilter(id)}
              >
                {label}
                {count > 0 && <em>{count > 99 ? '99+' : count}</em>}
              </button>
            ))}
          </div>
          <label className="nc-search">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" />
            </svg>
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索当前已加载通知"
              aria-label="搜索通知"
            />
            <kbd>⌘K</kbd>
          </label>
          <button
            className={cx('nc-filter-unread', unreadOnly && 'on')}
            onClick={() => setUnreadOnly((value) => !value)}
            aria-pressed={unreadOnly}
          >
            <span /> 只看未读
          </button>
        </div>

        {error && <div className="nc-error" role="alert">{error}</div>}

        <div className="nc-window-body">
          <div className="nc-window-list" role="tabpanel">
            {loading && visibleItems.length === 0 ? (
              <div className="nc-loading"><span /><span /><span /></div>
            ) : visibleItems.length === 0 ? (
              <div className="nc-empty">
                <span><MessageKindIcon kind={filter === 'message' ? 'message' : 'alarm'} size={27} /></span>
                <b>{query ? '没有匹配的通知' : unreadOnly ? '没有未读通知' : '这里还是空的'}</b>
                <p>{query ? '换个关键词，或清除搜索条件。' : '投递给我的消息与报警会统一出现在这里。'}</p>
              </div>
            ) : (
              visibleItems.map((item) => (
                <NotificationRow
                  key={item.targetId}
                  item={item}
                  variant="window"
                  selected={selectedId === item.targetId}
                  onOpen={(value) => void openItem(value)}
                />
              ))
            )}
            {hasMore && !query.trim() && (
              <button className="nc-load-more" onClick={() => void loadPage(page + 1, true)} disabled={loadingMore}>
                {loadingMore ? '正在加载…' : '加载更早的通知'}
              </button>
            )}
            {!hasMore && visibleItems.length > 0 && !query && (
              <div className="nc-list-end">已经到最早的通知了</div>
            )}
          </div>
          <aside className={cx('nc-detail-pane', !selected && 'empty')}>
            {selected ? (
              <NotificationDetail item={selected} onClose={() => setSelectedId(null)} />
            ) : (
              <div className="nc-detail-placeholder">
                <span><MessageKindIcon kind="message" size={25} /></span>
                <b>选择一条通知查看详情</b>
                <p>正文、事件编码、业务标识与接收时间会显示在这里。</p>
              </div>
            )}
          </aside>
        </div>
        <footer className="nc-window-status">
          <span>{state.lastSyncMs ? `最近同步 ${new Date(state.lastSyncMs).toLocaleTimeString()}` : '正在同步'}</span>
          <span>共 {total || visibleItems.length} 条 · 数据仅包含投递给我的记录</span>
        </footer>
      </section>
    </div>,
    document.body,
  )
}
