/**
 * 通知分类图标与统一的通知行。
 * 铃铛浮层、桌面卡片和通知窗口共用同一套信息层级，避免三处各画一种列表。
 */
import { cx } from '../components/ui'
import { relativeTime } from '../lib/format'
import type { MyMessage, MyMessageKind } from '../lib/myMessages'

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

export function NotificationRow({
  item,
  onOpen,
  variant = 'popover',
  selected = false,
}: {
  item: MyMessage
  onOpen: (item: MyMessage) => void
  variant?: 'popover' | 'widget' | 'window'
  selected?: boolean
}) {
  const receiveMs = Number(item.receiveMs)
  const time = receiveMs ? relativeTime(receiveMs) : '刚刚'
  return (
    <button
      type="button"
      data-notification-id={item.targetId}
      className={cx(
        'nc-row',
        `nc-row-${variant}`,
        !item.read && 'unread',
        selected && 'selected',
        `kind-${item.kind}`,
      )}
      onClick={() => onOpen(item)}
      aria-label={`${item.kind === 'alarm' ? '报警' : '消息'}：${item.title}，${item.read ? '已读' : '未读'}，${time}`}
    >
      <span className="nc-row-icon">
        <MessageKindIcon kind={item.kind} size={variant === 'window' ? 17 : 15} />
      </span>
      <span className="nc-row-copy">
        <span className="nc-row-title-line">
          <b>{item.title || '未命名通知'}</b>
          <time dateTime={receiveMs ? new Date(receiveMs).toISOString() : undefined}>{time}</time>
        </span>
        <span className="nc-row-excerpt">{item.content || '（通知没有正文）'}</span>
        <span className="nc-row-meta">
          <em>{item.kind === 'alarm' ? '报警' : '消息'}</em>
          {item.levelCode && <em className="nc-row-level">{item.levelCode}</em>}
          {!item.read && <i className="nc-row-unread">未读</i>}
        </span>
      </span>
      {!item.read && <i className="nc-row-dot" aria-hidden="true" />}
      {variant === 'window' && (
        <svg className="nc-row-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 18 6-6-6-6" />
        </svg>
      )}
    </button>
  )
}
