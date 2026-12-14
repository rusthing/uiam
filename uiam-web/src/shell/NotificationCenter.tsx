/**
 * 顶栏通知中心：数字角标、最近通知、快捷已读与完整通知窗口入口。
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
  const unread = state.summary.unreadTotal
  const alarmUnread = state.summary.unreadAlarm

  const items = useMemo(() => {
    const all = [...state.lists.message, ...state.lists.alarm]
      .sort((a, b) => Number(b.receiveMs) - Number(a.receiveMs))
    return all.filter((item) => {
      if (tab === 'unread') return !item.read
      if (tab === 'all') return true
      return item.kind === tab
    }).slice(0, 8)
  }, [state.lists, tab])

  const selected = useMemo(
    () => [...state.lists.message, ...state.lists.alarm]
      .find((item) => item.targetId === selectedId) ?? null,
    [state.lists, selectedId],
  )

  useEffect(() => {
    setMessageToastHandler((title, content, kind) => {
      if (open) return
      const text = content.trim()
      const summary = text.length > 90 ? `${text.slice(0, 90)}…` : text
      toast.info(`${kind === 'alarm' ? '【报警】' : '【消息】'}${title}${summary ? `\n${summary}` : ''}`)
    })
    return () => setMessageToastHandler(null)
  }, [open, toast])

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (selected) setSelectedId(null)
        else setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, selected])

  useEffect(() => {
    if (!open) setSelectedId(null)
  }, [open])

  const markAll = async () => {
    if (!unread || markingAll) return
    setActionError('')
    setMarkingAll(true)
    try {
      await myMessages.markAllRead()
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

  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: 'all', label: '全部' },
    { id: 'unread', label: '未读', count: unread },
    { id: 'message', label: '消息', count: state.summary.unreadMessage },
    { id: 'alarm', label: '报警', count: alarmUnread },
  ]

  return (
    <div className="mb-notifications" ref={rootRef}>
      <button
        className={cx('mb-status mb-bell', open && 'on', alarmUnread > 0 && 'has-alarm')}
        onClick={() => setOpen((value) => !value)}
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
          <header className="nc-pop-head">
            <div className="nc-pop-heading">
              <span className="nc-pop-icon"><MessageKindIcon kind="message" size={16} /></span>
              <div>
                <strong>通知中心</strong>
                <span>{unread ? `${unread} 条未读` : '全部已读'}</span>
              </div>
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
              <button className="nc-icon-btn" onClick={() => setOpen(false)} aria-label="关闭通知面板">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </div>
          </header>

          <div className="nc-pop-tabs" role="tablist" aria-label="通知筛选">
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

          {actionError && <div className="nc-error" role="alert">{actionError}</div>}

          <div className="nc-pop-body">
            {selected ? (
              <NotificationDetail item={selected} onClose={() => setSelectedId(null)} />
            ) : state.loading && items.length === 0 ? (
              <div className="nc-loading"><span /><span /><span /></div>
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
                <b>{tab === 'unread' ? '没有未读通知' : '暂无通知'}</b>
                <p>新消息和报警会即时出现在这里。</p>
              </div>
            ) : (
              items.map((item) => (
                <NotificationRow
                  key={item.targetId}
                  item={item}
                  selected={selectedId === item.targetId}
                  onOpen={(value) => void openItem(value)}
                />
              ))
            )}
          </div>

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
              disabled={!unread || markingAll}
            >
              {markingAll ? '处理中…' : '全部已读'}
            </button>
          </footer>
        </section>
      )}
      {createPortal(<span className="sr-only" aria-live="polite">{unread ? `${unread} 条未读通知` : ''}</span>, document.body)}
      <NotificationWindowHost />
    </div>
  )
}
