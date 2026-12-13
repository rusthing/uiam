/**
 * 个人消息/报警列表的共用展示。
 * 顶栏弹层与桌面 widget 共用，所有动作都走 myMessages store。
 */
import { useState } from 'react'
import { cx } from '../components/ui'
import { relativeTime } from '../lib/format'
import {
  myMessages,
  useMyMessages,
  type MyMessage,
  type MyMessageKind,
} from '../lib/myMessages'

export function MessageKindIcon({ kind, size = 16 }: { kind: MyMessageKind; size?: number }) {
  if (kind === 'alarm') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3.2 21 19H3L12 3.2Z" />
        <path d="M12 9v4.2" />
        <path d="M12 16.7h.01" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5.5h16v13H4z" />
      <path d="m4.5 7 7.5 5.4L19.5 7" />
    </svg>
  )
}

export function MessageFeed({
  kind,
  limit = 5,
  variant = 'popover',
  showHeader = false,
}: {
  kind: MyMessageKind
  limit?: number
  variant?: 'popover' | 'widget'
  showHeader?: boolean
}) {
  const state = useMyMessages()
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const items = state.lists[kind].slice(0, limit)
  const unread = kind === 'alarm' ? state.summary.unreadAlarm : state.summary.unreadMessage

  const openItem = async (item: MyMessage) => {
    setActionError('')
    setExpandedId((old) => (old === item.targetId ? null : item.targetId))
    if (item.read || busyId) return
    setBusyId(item.targetId)
    try {
      await myMessages.markRead(kind, item.targetId)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '标记已读失败')
    } finally {
      setBusyId(null)
    }
  }

  const markAll = async () => {
    if (!unread || busyId) return
    setActionError('')
    setBusyId('all')
    try {
      await myMessages.markAllRead(kind)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '全部已读失败')
    } finally {
      setBusyId(null)
    }
  }

  if (state.loading && items.length === 0) {
    return (
      <div className={cx('wm-feed', `wm-${variant}`)} data-wg-no-drag aria-label="正在加载消息">
        <div className="wm-skeleton" />
        <div className="wm-skeleton short" />
        <div className="wm-skeleton" />
      </div>
    )
  }

  if (!state.available && items.length === 0) {
    return (
      <div className={cx('wm-feed', `wm-${variant}`, 'wm-state')} data-wg-no-drag>
        <MessageKindIcon kind={kind} size={22} />
        <b>消息服务暂不可用</b>
        <span title={state.error ?? undefined}>{state.error || '请稍后重试'}</span>
        <button onClick={() => void myMessages.refresh()} disabled={state.refreshing}>
          重新连接
        </button>
      </div>
    )
  }

  return (
    <div className={cx('wm-feed', `wm-${variant}`)} data-wg-no-drag>
      {showHeader && (
        <div className="wm-feed-head">
          <span>
            {kind === 'alarm' ? '报警通知' : '普通消息'}
            {unread > 0 && <em>{unread > 99 ? '99+' : unread} 条未读</em>}
          </span>
          <button
            onClick={() => void markAll()}
            disabled={!unread || Boolean(busyId)}
            title={unread ? '将本分类全部消息标为已读' : '当前没有未读消息'}
          >
            全部已读
          </button>
        </div>
      )}
      {actionError && <div className="wm-action-error">{actionError}</div>}
      {state.error && items.length > 0 && (
        <div className="wm-action-error" title={state.error}>
          暂时无法更新，显示最近一次成功同步的内容
        </div>
      )}
      {items.length === 0 ? (
        <div className="wm-empty">
          <MessageKindIcon kind={kind} size={24} />
          <b>{kind === 'alarm' ? '暂无报警通知' : '暂无普通消息'}</b>
          <span>投递给我的{kind === 'alarm' ? '报警' : '消息'}会出现在这里</span>
        </div>
      ) : (
        <div className="wm-list">
          {items.map((item) => {
            const expanded = expandedId === item.targetId
            return (
              <article
                key={item.targetId}
                className={cx('wm-item', !item.read && 'unread', expanded && 'expanded', `kind-${kind}`)}
              >
                <button
                  className="wm-item-main"
                  onClick={() => void openItem(item)}
                  aria-expanded={expanded}
                  title={item.read ? item.title : `${item.title}（点击查看并标记已读）`}
                >
                  <span className="wm-item-icon">
                    <MessageKindIcon kind={kind} size={15} />
                  </span>
                  <span className="wm-item-copy">
                    <span className="wm-item-title">
                      <i className="wm-unread-dot" aria-hidden="true" />
                      <b>{item.title || '未命名消息'}</b>
                    </span>
                    <span className="wm-item-meta">
                      <time dateTime={new Date(Number(item.receiveMs)).toISOString()}>
                        {Number(item.receiveMs) ? relativeTime(Number(item.receiveMs)) : '刚刚'}
                      </time>
                      {item.levelCode && <em>{item.levelCode}</em>}
                    </span>
                  </span>
                </button>
                {expanded && (
                  <div className="wm-detail">
                    <p>{item.content || '（消息没有正文）'}</p>
                    <div>
                      <span>{item.eventCode}</span>
                      <time>{Number(item.receiveMs) ? new Date(Number(item.receiveMs)).toLocaleString() : ''}</time>
                    </div>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
      {items.length > 0 && (
        <div className="wm-feed-foot">
          <span>{state.refreshing ? '正在更新…' : `仅显示投递给我的${kind === 'alarm' ? '报警' : '消息'}`}</span>
          <button onClick={() => void markAll()} disabled={!unread || Boolean(busyId)}>
            {busyId === 'all' ? '处理中…' : '全部已读'}
          </button>
        </div>
      )}
    </div>
  )
}
