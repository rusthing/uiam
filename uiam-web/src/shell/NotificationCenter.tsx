/**
 * 顶栏通知中心：数字角标、最近通知、快捷已读与完整通知窗口入口。
 * 浮层只承担快速扫读；更早记录和连续分拣进入独立通知窗口。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../components/ui'
import { useToast } from '../components/Toast'
import {
  myMessages,
  setMessageToastHandler,
  useMyMessages,
  type MyMessage,
  type MyMessageKind,
} from '../lib/myMessages'
import { MessageKindIcon, NotificationRow } from './MessageFeed'
import { NotificationDetail } from './NotificationDetail'
import { openNotificationWindow, NotificationWindowHost } from './NotificationWindow'

type Tab = 'all' | 'unread' | MyMessageKind

export function NotificationCenter() {
  const state = useMyMessages()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [markingAll, setMarkingAll] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const bellRef = useRef<HTMLButtonElement>(null)
  const unread = state.summary.unreadTotal
  const alarmUnread = state.summary.unreadAlarm

  const allItems = useMemo(() => (
    [...state.lists.message, ...state.lists.alarm]
      .sort((a, b) => Number(b.receiveMs) - Number(a.receiveMs))
  ), [state.lists])

  const items = useMemo(() => allItems.filter((item) => {
    if (tab === 'unread') return !item.read
    if (tab === 'all') return true
    return item.kind === tab
  }).slice(0, 6), [allItems, tab])

  const selected = useMemo(
    () => allItems.find((item) => item.targetId === selectedId) ?? null,
    [allItems, selectedId],
  )

  const markAllKind: MyMessageKind | undefined = tab === 'message' || tab === 'alarm' ? tab : undefined
  const markAllCount = markAllKind === 'message'
    ? state.summary.unreadMessage
    : markAllKind === 'alarm'
      ? state.summary.unreadAlarm
      : unread

  useEffect(() => {
    setMessageToastHandler(({ title, content, kind, deliveryId }) => {
      if (open) return
      const text = content.trim()
      const summary = text.length > 110 ? `${text.slice(0, 110)}…` : text
      toast.info(summary || '点击查看通知详情', {
        title,
        tone: kind === 'alarm' ? 'alarm' : 'default',
        duration: 6500,
        action: {
          label: '查看',
          onClick: () => {
            setOpen(false)
            openNotificationWindow(undefined, deliveryId)
          },
        },
      })
    })
    return () => setMessageToastHandler(null)
  }, [open, toast])

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
        setSelectedId(null)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (selectedId) {
          setSelectedId(null)
          requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>('[data-notification-id], [role="tab"][aria-selected="true"]')?.focus())
        } else {
          setOpen(false)
          bellRef.current?.focus()
        }
        return
      }
      if (event.key !== 'Tab') return
      const panel = rootRef.current?.querySelector<HTMLElement>('.nc-pop')
      if (!panel) return
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      )).filter((node) => node.offsetParent !== null)
      if (!nodes.length) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, selectedId])

  useEffect(() => {
    if (!open) {
      setSelectedId(null)
      return
    }
    const raf = requestAnimationFrame(() => {
      rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [open])

  useEffect(() => {
    if (!selectedId) return
    const raf = requestAnimationFrame(() => {
      rootRef.current?.querySelector<HTMLElement>('.nc-pop-detail .nc-back-button')?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [selectedId])

  const close = () => {
    setOpen(false)
    setSelectedId(null)
    bellRef.current?.focus()
  }

  const markAll = async () => {
    if (!markAllCount || markingAll) return
    setActionError('')
    setMarkingAll(true)
    try {
      await myMessages.markAllRead(markAllKind)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '全部已读失败')
    } finally {
      setMarkingAll(false)
    }
  }

  const openItem = async (item: MyMessage) => {
    setActionError('')
    setSelectedId(item.targetId)
    if (item.read) return
    try {
      await myMessages.markRead(item.kind, item.targetId)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '标记已读失败')
    }
  }

  const quickRead = async (item: MyMessage) => {
    setActionError('')
    try {
      await myMessages.markRead(item.kind, item.targetId)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '标记已读失败')
    }
  }

  const nextUnread = () => {
    const next = items.find((item) => !item.read && item.targetId !== selectedId)
    if (!next) return
    void openItem(next)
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

  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: 'all', label: '全部' },
    { id: 'unread', label: '未读', count: unread },
    { id: 'message', label: '消息', count: state.summary.unreadMessage },
    { id: 'alarm', label: '报警', count: alarmUnread },
  ]

  return (
    <div className="mb-notifications" ref={rootRef}>
      <button
        ref={bellRef}
        className={cx('mb-status mb-bell', open && 'on', alarmUnread > 0 && 'has-alarm')}
        onClick={() => {
          if (open) close()
          else setOpen(true)
        }}
        title={unread ? `${unread} 条未读通知` : '消息与报警'}
        aria-label={unread ? `通知中心，${unread} 条未读` : '通知中心'}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8.5a6 6 0 0 0-12 0c0 7-2.5 7-2.5 8.5h17C20.5 15.5 18 15.5 18 8.5Z" />
          <path d="M9.7 20a2.6 2.6 0 0 0 4.6 0" />
        </svg>
        {unread > 0 && <span className="mb-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <section className="nc-pop" role="dialog" aria-label="通知中心快捷面板">
          {selected ? (
            <div className="nc-pop-detail">
              <NotificationDetail
                item={selected}
                onClose={() => {
                  setSelectedId(null)
                  requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>('[data-notification-id], [role="tab"][aria-selected="true"]')?.focus())
                }}
                onNextUnread={items.some((item) => !item.read && item.targetId !== selectedId) ? nextUnread : undefined}
              />
            </div>
          ) : (
            <>
              <header className="nc-pop-head">
                <div className="nc-pop-heading">
                  <strong>通知中心</strong>
                  <span>{unread ? `${unread} 条未读` : '全部已读'}</span>
                </div>
                <div className="nc-pop-head-actions">
                  <button
                    className="nc-icon-btn"
                    onClick={() => void myMessages.refresh()}
                    title="立即刷新"
                    aria-label="立即刷新通知"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.7" /><path d="M20 4v7h-7" /></svg>
                  </button>
                  <button className="nc-icon-btn" onClick={close} aria-label="关闭通知面板">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
                  </button>
                </div>
              </header>

              <div className="nc-tabs nc-pop-tabs" role="tablist" aria-label="通知筛选" onKeyDown={onTabKeyDown}>
                {tabs.map((item) => (
                  <button
                    key={item.id}
                    role="tab"
                    aria-selected={tab === item.id}
                    className={cx(tab === item.id && 'on', item.id === 'alarm' && Boolean(item.count) && 'alarm')}
                    onClick={() => { setTab(item.id); setSelectedId(null) }}
                  >
                    {item.label}
                    {Boolean(item.count) && <em>{item.count! > 99 ? '99+' : item.count}</em>}
                  </button>
                ))}
              </div>
            </>
          )}

          {actionError && <div className="nc-error" role="alert">{actionError}</div>}

          {!selected && (
            <div className="nc-pop-body">
              {state.loading && items.length === 0 ? (
                <div className="nc-loading" aria-label="正在加载通知"><span /><span /><span /></div>
              ) : !state.available && items.length === 0 ? (
                <div className="nc-empty nc-empty-small">
                  <span><MessageKindIcon kind="message" size={23} /></span>
                  <b>消息服务暂不可用</b>
                  <p>{state.error || '请稍后重试'}</p>
                  <button className="nc-btn nc-btn-primary" onClick={() => void myMessages.refresh()}>重新连接</button>
                </div>
              ) : items.length === 0 ? (
                <div className="nc-empty nc-empty-small">
                  <span><MessageKindIcon kind={tab === 'alarm' ? 'alarm' : 'message'} size={24} /></span>
                  <b>{tab === 'unread' ? '未读通知已清空' : tab === 'alarm' ? '暂无报警通知' : tab === 'message' ? '暂无消息通知' : '暂无新通知'}</b>
                  <p>{tab === 'unread' ? '处理得很及时，休息一下吧。' : '新的消息和报警会第一时间出现在这里。'}</p>
                </div>
              ) : (
                items.map((item) => (
                  <NotificationRow
                    key={item.targetId}
                    item={item}
                    onOpen={(value) => void openItem(value)}
                    onRead={(value) => void quickRead(value)}
                  />
                ))
              )}
            </div>
          )}

          {!selected && (
            <footer className="nc-pop-foot">
              <button
                className="nc-pop-all"
                onClick={() => { setOpen(false); openNotificationWindow() }}
              >
                查看全部通知
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              </button>
              <button
                className="nc-pop-read"
                onClick={() => void markAll()}
                disabled={!markAllCount || markingAll}
              >
                {markingAll ? '处理中…' : '全部已读'}
              </button>
            </footer>
          )}
        </section>
      )}
      {createPortal(<span className="sr-only" aria-live="polite">{unread ? `${unread} 条未读通知` : ''}</span>, document.body)}
      <NotificationWindowHost />
    </div>
  )
}
