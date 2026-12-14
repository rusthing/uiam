/**
 * 通知分类图标与统一通知行。
 * 浮层、桌面卡片和大窗共用同一信息层级：标题、摘要、来源、时间；
 * 类型只由图标和颜色表达，未读不重复贴文字标签。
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
  onRead,
  variant = 'popover',
  selected = false,
  keyboardSelected = false,
}: {
  item: MyMessage
  onOpen: (item: MyMessage) => void
  /** 提供时，未读行显示悬停快捷已读；卡片整行直接进入大窗，不显示该动作。 */
  onRead?: (item: MyMessage) => void
  variant?: 'popover' | 'widget' | 'window'
  selected?: boolean
  keyboardSelected?: boolean
}) {
  const receiveMs = Number(item.receiveMs)
  const time = receiveMs ? relativeTime(receiveMs) : '刚刚'
  const source = item.eventSourceCode || (item.kind === 'alarm' ? '报警中心' : '消息中心')
  return (
    <div className={cx('nc-row-shell', onRead && !item.read && 'has-quick')}>
      <button
        type="button"
        data-notification-id={item.targetId}
        className={cx(
          'nc-row',
          `nc-row-${variant}`,
          !item.read && 'unread',
          (selected || keyboardSelected) && 'selected',
          keyboardSelected && 'keyboard-selected',
          `kind-${item.kind}`,
        )}
        onClick={() => onOpen(item)}
        aria-expanded={selected}
        aria-label={`${item.kind === 'alarm' ? '报警' : '消息'}：${item.title}，${item.read ? '已读' : '未读'}，${source}，${time}`}
      >
        <span className="nc-row-icon">
          <MessageKindIcon kind={item.kind} size={variant === 'window' ? 17 : 15} />
        </span>
        <span className="nc-row-copy">
          <span className="nc-row-title-line">
            <b>{item.title || '未命名通知'}</b>
            <time dateTime={receiveMs ? new Date(receiveMs).toISOString() : undefined}>{time}</time>
          </span>
          <span className="nc-row-preview">
            <span className="nc-row-source">{source}</span>
            <span className="nc-row-separator" aria-hidden="true">·</span>
            <span className="nc-row-excerpt">{item.content || '（通知没有正文）'}</span>
          </span>
        </span>
        {!item.read && <i className="nc-row-dot" aria-hidden="true" />}
      </button>
      {onRead && !item.read && (
        <button
          type="button"
          className="nc-row-quick"
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation()
            onRead(item)
          }}
          aria-label={`将“${item.title}”标为已读`}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>
          标已读
        </button>
      )}
    </div>
  )
}
