/**
 * 通知中心大窗：单栏信息流、按需详情、分类/未读筛选、当前结果搜索与分页。
 * 列表优先复用全局最近记录；只有翻页和切换筛选才请求服务端。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../components/ui'
import { myMessages, useMyMessages, type MyMessage, type MyMessageKind } from '../lib/myMessages'
import { NotificationDetail } from './NotificationDetail'
import { MessageKindIcon, NotificationRow } from './MessageFeed'

type Tab = 'all' | 'unread' | MyMessageKind

const PAGE_SIZE = 20
const OPEN_EVENT = 'uiam:open-notification-center'

interface NotificationWindowRequest {
  targetId?: string
  deliveryId?: string
}

/** 任意 widget / 顶栏入口都能打开同一扇通知大窗；携带 ID 时直接定位该条。 */
export function openNotificationWindow(targetId?: string, deliveryId?: string) {
  window.dispatchEvent(new CustomEvent<NotificationWindowRequest>(OPEN_EVENT, {
    detail: { targetId, deliveryId },
  }))
}

/** 挂在桌面外壳常驻一次，避免每个入口各维护一份开关。 */
export function NotificationWindowHost() {
  const [open, setOpen] = useState(false)
  const [request, setRequest] = useState<NotificationWindowRequest>({})
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<NotificationWindowRequest | string | undefined>).detail
      // 兼容早期只传 targetId 字符串的调用。
      setRequest(typeof detail === 'string' || detail === undefined ? { targetId: detail } : detail)
      setOpen(true)
    }
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_EVENT, onOpen)
  }, [])
  return <NotificationWindow open={open} initialTargetId={request.targetId} initialDeliveryId={request.deliveryId} onClose={() => setOpen(false)} />
}

export function NotificationWindow({ open, initialTargetId, initialDeliveryId, onClose }: {
  open: boolean
  initialTargetId?: string
  initialDeliveryId?: string
  onClose: () => void
}) {
  const state = useMyMessages()
  const [tab, setTab] = useState<Tab>('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [cursorId, setCursorId] = useState<string | null>(null)
  const [remoteItems, setRemoteItems] = useState<MyMessage[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [endReached, setEndReached] = useState(false)
  const knownIds = useRef(new Set<string>())
  const pendingReads = useRef(new Set<string>())
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const dialogRef = useRef<HTMLElement>(null)
  const feedRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const requestSeq = useRef(0)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  const filterKind: MyMessageKind | undefined = tab === 'message' || tab === 'alarm' ? tab : undefined
  const unreadOnly = tab === 'unread'
  const filterUnread = filterKind === 'message'
    ? state.summary.unreadMessage
    : filterKind === 'alarm'
      ? state.summary.unreadAlarm
      : state.summary.unreadTotal

  const baseItems = useMemo(() => {
    const merged = [...remoteItems, ...state.lists.message, ...state.lists.alarm]
    const map = new Map<string, MyMessage>()
    for (const item of merged) {
      const previous = map.get(item.targetId)
      // 已读是单向状态，任一副本为已读就不能被旧分页快照覆盖。
      map.set(item.targetId, previous ? { ...item, read: previous.read || item.read } : item)
    }
    return [...map.values()].sort((a, b) => Number(b.receiveMs) - Number(a.receiveMs))
  }, [state.lists, remoteItems])

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return baseItems.filter((item) => {
      if (filterKind && item.kind !== filterKind) return false
      if (unreadOnly && item.read) return false
      if (q && !`${item.title} ${item.content} ${item.eventCode} ${item.eventSourceCode ?? ''}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [baseItems, filterKind, unreadOnly, query])

  const selected = baseItems.find((item) => item.targetId === selectedId) ?? null
  const cursorIndex = visibleItems.findIndex((item) => item.targetId === cursorId)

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
      if (!filterKind) {
        const [messagePage, alarmPage] = await Promise.all([
          myMessages.queryPage({ kind: 'message', unreadOnly, pageNum: nextPage, pageSize: PAGE_SIZE }),
          myMessages.queryPage({ kind: 'alarm', unreadOnly, pageNum: nextPage, pageSize: PAGE_SIZE }),
        ])
        if (seq !== requestSeq.current) return
        mergeItems([...messagePage.list, ...alarmPage.list])
        setTotal(messagePage.total + alarmPage.total)
      } else {
        const result = await myMessages.queryPage({ kind: filterKind, unreadOnly, pageNum: nextPage, pageSize: PAGE_SIZE })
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
  }, [filterKind, unreadOnly])

  useEffect(() => {
    if (!open) return
    setSelectedId(null)
    setCursorId(null)
    setQuery('')
    setTab('all')
    setRemoteItems([])
    setTotal(0)
    setError('')
  }, [open])

  useEffect(() => {
    if (!open) return
    const restore = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const raf = requestAnimationFrame(() => dialogRef.current?.focus())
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
    if (!selectedId) return
    const raf = requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>('.nc-window-detail .nc-back-button')?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [selectedId])

  const scrollCursorIntoView = useCallback((index: number) => {
    requestAnimationFrame(() => {
      const row = feedRef.current?.querySelectorAll<HTMLElement>('.nc-row')[index]
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
  }, [])

  const moveCursor = useCallback((direction: number) => {
    if (!visibleItems.length) return
    const next = Math.max(0, Math.min(visibleItems.length - 1, cursorIndex + direction))
    const item = visibleItems[next]
    setCursorId(item.targetId)
    scrollCursorIntoView(next)
  }, [cursorIndex, visibleItems, scrollCursorIntoView])

  const openItem = useCallback(async (item: MyMessage) => {
    setSelectedId(item.targetId)
    setCursorId(item.targetId)
    if (item.read || pendingReads.current.has(item.targetId)) return
    pendingReads.current.add(item.targetId)
    // 先更新分页快照；全局 store 随后也会同步，轮询快照不能覆盖这个乐观状态。
    setRemoteItems((old) => old.map((value) => (
      value.targetId === item.targetId ? { ...value, read: true } : value
    )))
    if (unreadOnly) setTotal((old) => Math.max(0, old - 1))
    try {
      await myMessages.markRead(item.kind, item.targetId, true)
    } catch (reason) {
      setRemoteItems((old) => old.map((value) => (
        value.targetId === item.targetId ? { ...value, read: false } : value
      )))
      if (unreadOnly) setTotal((old) => old + 1)
      setError(reason instanceof Error ? reason.message : '标记已读失败')
    } finally {
      pendingReads.current.delete(item.targetId)
    }
  }, [unreadOnly])

  const nextUnread = useCallback(() => {
    const next = visibleItems.find((item) => !item.read && item.targetId !== selectedId)
    if (!next) return
    setSelectedId(next.targetId)
    setCursorId(next.targetId)
    const index = visibleItems.findIndex((item) => item.targetId === next.targetId)
    if (index >= 0) scrollCursorIntoView(index)
    void openItem(next)
  }, [selectedId, visibleItems, openItem, scrollCursorIntoView])

  const initialOpened = useRef(false)
  useEffect(() => {
    if (!open) {
      initialOpened.current = false
      return
    }
    if (initialOpened.current || (!initialTargetId && !initialDeliveryId) || loading) return
    const target = baseItems.find((item) => (
      initialTargetId ? item.targetId === initialTargetId : item.deliveryId === initialDeliveryId
    ))
    if (!target) return
    initialOpened.current = true
    setSelectedId(target.targetId)
    setCursorId(target.targetId)
    const index = visibleItems.findIndex((item) => item.targetId === target.targetId)
    if (index >= 0) {
      requestAnimationFrame(() => {
        feedRef.current?.querySelectorAll<HTMLElement>('.nc-row')[index]?.scrollIntoView({ block: 'center' })
      })
    }
    if (!target.read) void openItem(target)
  }, [open, initialTargetId, initialDeliveryId, loading, baseItems, visibleItems, openItem])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      const onTab = Boolean(target?.closest?.('[role="tab"]'))

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        if (selectedId) {
          setSelectedId(null)
          dialogRef.current?.focus()
        } else {
          closeRef.current()
        }
        return
      }
      if (event.key === 'Tab') {
        if (!dialogRef.current) return
        const scope: ParentNode = dialogRef.current.querySelector('.nc-window-detail') ?? dialogRef.current
        const nodes = Array.from(scope.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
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
        return
      }
      if (typing || onTab || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        moveCursor(1)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        moveCursor(-1)
        return
      }
      const cursor = visibleItems.find((item) => item.targetId === cursorId)
      if (event.key === 'Enter' && cursor && (target === dialogRef.current || target?.classList.contains('nc-row'))) {
        event.preventDefault()
        void openItem(cursor)
        return
      }
      if (event.key.toLowerCase() === 'u' && cursor && !cursor.read) {
        event.preventDefault()
        void openItem(cursor)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, selectedId, cursorId, visibleItems, moveCursor, openItem])

  if (!open) return null

  const markAll = async () => {
    if (!filterUnread || actionBusy) return
    setActionBusy(true)
    setError('')
    setSelectedId(null)
    setCursorId(null)
    const previousRemote = remoteItems
    setRemoteItems((old) => old.map((item) => (
      !filterKind || item.kind === filterKind ? { ...item, read: true } : item
    )))
    try {
      await myMessages.markAllRead(filterKind)
      await myMessages.refresh()
      if (unreadOnly) {
        setTotal(0)
        setEndReached(true)
      }
    } catch (reason) {
      setRemoteItems(previousRemote)
      setError(reason instanceof Error ? reason.message : '全部已读失败')
    } finally {
      setActionBusy(false)
    }
  }

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
    const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
    next.focus()
    next.click()
  }

  const selectTab = (next: Tab) => {
    if (next === tab) return
    setTab(next)
    setSelectedId(null)
    setCursorId(null)
    setRemoteItems([])
    setTotal(0)
  }

  const hasMore = !endReached && remoteItems.length < total && !query.trim()
  const tabs: Array<{ id: Tab; label: string; count?: number; alarm?: boolean }> = [
    { id: 'all', label: '全部' },
    { id: 'unread', label: '未读', count: state.summary.unreadTotal },
    { id: 'message', label: '消息', count: state.summary.unreadMessage },
    { id: 'alarm', label: '报警', count: state.summary.unreadAlarm, alarm: true },
  ]
  const searchShortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'
  let lastDay = ''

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
            <h2>通知中心</h2>
            <span>{state.summary.unreadTotal ? `${state.summary.unreadTotal} 条未读` : '全部已读'}</span>
          </div>
          <div className="nc-window-actions">
            <button className="nc-icon-btn" onClick={() => void myMessages.refresh()} aria-label="刷新通知" title="刷新">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.7" /><path d="M20 4v7h-7" /></svg>
            </button>
            <button className="nc-icon-btn" onClick={onClose} aria-label="关闭通知中心" title="关闭（Esc）">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </header>

        <div className="nc-window-toolbar">
          <div className="nc-window-tabbar">
          <div className="nc-tabs nc-window-tabs" role="tablist" aria-label="通知筛选" onKeyDown={onTabKeyDown}>
            {tabs.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={tab === item.id}
                className={cx(tab === item.id && 'on', item.alarm && Boolean(item.count) && 'alarm')}
                onClick={() => selectTab(item.id)}
              >
                {item.label}
                {Boolean(item.count) && <em>{item.count! > 99 ? '99+' : item.count}</em>}
              </button>
            ))}
          </div>
          <button
            className="nc-text-action nc-window-mark-all"
            onClick={() => void markAll()}
            disabled={!filterUnread || actionBusy}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m2 12 4 4L16 6" /><path d="m10 15 3 3L22 7" /></svg>
            {actionBusy ? '处理中…' : '全部已读'}
          </button>
          </div>
          <div className="nc-search">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" />
            </svg>
            <label className="sr-only" htmlFor="nc-search-input">搜索当前已加载通知</label>
            <input
              id="nc-search-input"
              ref={searchRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setSelectedId(null)
                setCursorId(null)
              }}
              placeholder="搜索已加载的通知"
              autoComplete="off"
            />
            {query ? (
              <button
                type="button"
                className="nc-search-clear"
                aria-label="清空搜索"
                title="清空搜索"
                onClick={() => {
                  setQuery('')
                  searchRef.current?.focus()
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            ) : (
              <kbd>{searchShortcut}</kbd>
            )}
          </div>
        </div>

        {error && <div className="nc-error nc-window-error" role="alert">{error}</div>}

        <div className="nc-window-body">
          <div ref={feedRef} className="nc-feed nc-window-list" role="tabpanel" aria-label="通知列表">
            {loading && visibleItems.length === 0 ? (
              <div className="nc-loading" aria-label="正在加载通知"><span /><span /><span /><span /></div>
            ) : visibleItems.length === 0 ? (
              <div className="nc-empty">
                <span><MessageKindIcon kind={filterKind === 'alarm' ? 'alarm' : 'message'} size={25} /></span>
                <b>{query ? '没有匹配的通知' : unreadOnly ? '没有未读通知' : '这里还是空的'}</b>
                <p>{query ? '换个关键词，或清空搜索后再试。' : unreadOnly ? '所有通知都已处理，新的消息与报警会出现在这里。' : '投递给我的消息与报警会统一出现在这里。'}</p>
                {error && <button className="nc-btn nc-btn-primary" onClick={() => void loadPage(1, false)}>重新加载</button>}
              </div>
            ) : (
              <>
                {visibleItems.map((item) => {
                  const day = dayLabel(Number(item.receiveMs))
                  const showDay = day !== lastDay
                  lastDay = day
                  return (
                    <div key={item.targetId}>
                      {showDay && <div className="nc-group-label">{day}</div>}
                      <NotificationRow
                        item={item}
                        variant="window"
                        selected={selectedId === item.targetId}
                        keyboardSelected={cursorId === item.targetId}
                        onOpen={(value) => void openItem(value)}
                        onRead={(value) => void openItem(value)}
                      />
                    </div>
                  )
                })}
                {hasMore && !query.trim() && (
                  <button className="nc-load-more" onClick={() => void loadPage(page + 1, true)} disabled={loadingMore}>
                    {loadingMore ? '正在加载…' : '加载更早的通知'}
                  </button>
                )}
                {!hasMore && !query.trim() && <div className="nc-list-end"><span />已经到最早的通知了<span /></div>}
                {query.trim() && <div className="nc-list-end">仅搜索当前已加载的通知，清空关键词可继续翻找</div>}
              </>
            )}
          </div>
          {selected && (
            <aside className="nc-window-detail" aria-label="通知详情">
              <NotificationDetail
                item={selected}
                onClose={() => { setSelectedId(null); dialogRef.current?.focus() }}
                onNextUnread={visibleItems.some((item) => !item.read && item.targetId !== selectedId) ? nextUnread : undefined}
              />
            </aside>
          )}
        </div>
        <footer className="nc-window-status">
          <span>{state.lastSyncMs ? `最近同步 ${new Date(state.lastSyncMs).toLocaleTimeString('zh-CN', { hour12: false })}` : '正在同步'} · 共 {total || visibleItems.length} 条</span>
          <span className="nc-keyboard-hints">
            <span><kbd>↑</kbd><kbd>↓</kbd>选择</span>
            <span><kbd>Enter</kbd>查看</span>
            <span><kbd>U</kbd>标已读</span>
            <span><kbd>Esc</kbd>返回</span>
          </span>
        </footer>
      </section>
    </div>,
    document.body,
  )
}

function dayLabel(receiveMs: number) {
  if (!receiveMs) return '时间未知'
  const date = new Date(receiveMs)
  const now = new Date()
  const yesterday = new Date()
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === now.toDateString()) return '今天'
  if (date.toDateString() === yesterday.toDateString()) return '昨天'
  return new Intl.DateTimeFormat('zh-CN', {
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(date)
}
