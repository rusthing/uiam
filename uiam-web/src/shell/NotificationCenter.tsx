/**
 * 顶栏通知中心：未读角标、最近消息/报警、新消息桌面内提示。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../components/ui'
import { useToast } from '../components/Toast'
import {
  myMessages,
  setMessageToastHandler,
  useMyMessages,
  type MyMessageKind,
} from '../lib/myMessages'
import { MessageFeed, MessageKindIcon } from './MessageFeed'

type Tab = 'all' | MyMessageKind

export function NotificationCenter() {
  const state = useMyMessages()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('all')
  const [actionError, setActionError] = useState('')
  const [markingAll, setMarkingAll] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const unread = state.summary.unreadTotal
  const alarmUnread = state.summary.unreadAlarm

  useEffect(() => {
    setMessageToastHandler((title, content, kind) => {
      // 正在看通知弹层时不重复弹 toast；列表本身会即时出现新消息。
      if (rootRef.current?.contains(document.activeElement) && open) return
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
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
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

  const tabs: Array<{ id: Tab; label: string; count: number }> = [
    { id: 'all', label: '全部', count: unread },
    { id: 'message', label: '普通', count: state.summary.unreadMessage },
    { id: 'alarm', label: '报警', count: alarmUnread },
  ]

  return (
    <div className="mb-notifications" ref={rootRef}>
      <button
        className={cx('mb-status mb-bell', open && 'on', alarmUnread > 0 && 'has-alarm')}
        onClick={() => setOpen((value) => !value)}
        title={unread ? `${unread} 条未读消息/报警` : '消息与报警'}
        aria-label={unread ? `消息与报警，${unread} 条未读` : '消息与报警'}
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
        <section className="mb-notify-pop" role="dialog" aria-label="消息与报警通知中心">
          <header className="mb-notify-head">
            <div>
              <strong>通知中心</strong>
              <span>{unread ? `${unread} 条未读` : '全部已读'}</span>
            </div>
            <button
              className="mb-notify-refresh"
              onClick={() => void myMessages.refresh()}
              title="立即刷新"
              aria-label="立即刷新消息"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 11a8 8 0 1 0-2.3 6.7" />
                <path d="M20 4v7h-7" />
              </svg>
            </button>
          </header>
          <div className="mb-notify-tabs" role="tablist" aria-label="消息分类">
            {tabs.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={tab === item.id}
                className={cx(tab === item.id && 'on', item.id === 'alarm' && item.count > 0 && 'alarm')}
                onClick={() => setTab(item.id)}
              >
                {item.label}
                {item.count > 0 && <em>{item.count > 99 ? '99+' : item.count}</em>}
              </button>
            ))}
          </div>
          {actionError && <div className="wm-action-error" role="alert">{actionError}</div>}
          <div className="mb-notify-body">
            {tab === 'all' ? (
              <div className="mb-notify-all">
                <section>
                  <h3><MessageKindIcon kind="message" size={14} /> 普通消息</h3>
                  <MessageFeed kind="message" limit={3} showHeader />
                </section>
                <section className="alarm-section">
                  <h3><MessageKindIcon kind="alarm" size={14} /> 报警通知</h3>
                  <MessageFeed kind="alarm" limit={3} />
                </section>
              </div>
            ) : (
              <MessageFeed kind={tab} limit={8} showHeader />
            )}
          </div>
          <footer className="mb-notify-foot">
            <span>仅显示投递给我的记录 · 每 20 秒及窗口激活时刷新</span>
            <button
              onClick={() => void markAll()}
              disabled={!unread || markingAll}
              title="普通消息和报警全部标为已读"
            >
              {markingAll ? '处理中…' : '全部已读'}
            </button>
          </footer>
        </section>
      )}
      {createPortal(<span className="sr-only" aria-live="polite">{unread ? `${unread} 条未读通知` : ''}</span>, document.body)}
    </div>
  )
}
