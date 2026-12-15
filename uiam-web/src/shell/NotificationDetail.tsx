/** 通知正文与追溯信息；浮层就地展开和大窗滑出详情共用。 */
import type { MyMessage } from '../lib/myMessages'
import { MessageKindIcon } from './MessageFeed'

export function NotificationDetail({
  item,
  onClose,
  onNextUnread,
}: {
  item: MyMessage
  onClose?: () => void
  onNextUnread?: () => void
}) {
  const receiveMs = Number(item.receiveMs)
  const isAlarm = item.kind === 'alarm'
  return (
    <article className={`nc-detail kind-${item.kind}`}>
      <div className="nc-detail-topline">
        {onClose && (
          <button type="button" className="nc-back-button" onClick={onClose} aria-label="返回通知列表">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
            返回列表
          </button>
        )}
        <span className="nc-detail-kicker">
          <MessageKindIcon kind={item.kind} size={13} />
          {isAlarm ? alarmLevelLabel(item.levelCode) : '普通消息'}
        </span>
      </div>
      <h3>{item.title || '未命名通知'}</h3>
      <time className="nc-detail-time" dateTime={receiveMs ? new Date(receiveMs).toISOString() : undefined}>
        {receiveMs ? new Date(receiveMs).toLocaleString() : '接收时间未知'}
      </time>
      <div className="nc-detail-body">{item.content || '（消息没有正文）'}</div>
      <div className="nc-detail-source">
        <MessageKindIcon kind={item.kind} size={14} />
        <span>来源</span>
        <b>{item.eventSourceCode || (isAlarm ? '报警中心' : '消息中心')}</b>
      </div>
      <details className="nc-detail-tech">
        <summary>技术信息</summary>
        <dl>
          <div><dt>事件编码</dt><dd>{item.eventCode || '—'}</dd></div>
          {item.levelCode && <div><dt>报警级别代码</dt><dd>{item.levelCode}</dd></div>}
          {item.levelValue != null && <div><dt>级别值</dt><dd>{item.levelValue}</dd></div>}
          {item.eventSourceCode && <div><dt>事件来源</dt><dd>{item.eventSourceCode}</dd></div>}
          {item.businessId && <div><dt>业务 ID</dt><dd>{item.businessId}</dd></div>}
          {item.deliveryId && <div><dt>投递 ID</dt><dd>{item.deliveryId}</dd></div>}
          {item.ext && (
            <div className="nc-detail-ext-row">
              <dt>附加数据</dt>
              <dd><pre>{formatExt(item.ext)}</pre></dd>
            </div>
          )}
        </dl>
      </details>
      {(onNextUnread || item.read) && (
        <footer className="nc-detail-footer">
          <span className="nc-detail-read-state">
            <i className={item.read ? 'is-read' : 'is-unread'} aria-hidden="true" />
            {item.read ? '已读' : '正在标记为已读'}
          </span>
          {onNextUnread && (
            <button type="button" className="nc-text-action" onClick={onNextUnread}>
              下一条未读
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
          )}
        </footer>
      )}
    </article>
  )
}

const LEVEL_LABELS: Record<string, string> = {
  default_urgent: '紧急',
  default_severe: '严重',
  default_major: '较重',
  default_general: '一般',
  critical: '严重',
  warning: '警告',
  info: '提醒',
}

function alarmLevelLabel(code?: string | null) {
  if (!code) return '报警通知'
  return LEVEL_LABELS[code] ?? code
}

function formatExt(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}
