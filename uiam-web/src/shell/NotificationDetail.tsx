/** 通知完整正文与追溯信息；浮层就地展开和大窗右侧详情共用。 */
import { cx } from '../components/ui'
import type { MyMessage } from '../lib/myMessages'
import { MessageKindIcon } from './MessageFeed'

export function NotificationDetail({ item, onClose }: { item: MyMessage; onClose?: () => void }) {
  const receiveMs = Number(item.receiveMs)
  return (
    <article className={cx('nc-detail', `kind-${item.kind}`)}>
      <header>
        <span className="nc-detail-icon"><MessageKindIcon kind={item.kind} size={20} /></span>
        <div>
          <span className="nc-detail-kicker">{item.kind === 'alarm' ? '报警通知' : '普通消息'}</span>
          <h3>{item.title || '未命名通知'}</h3>
        </div>
        {onClose && (
          <button className="nc-icon-btn" onClick={onClose} aria-label="收起详情" title="收起详情">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        )}
      </header>
      <div className="nc-detail-body">{item.content || '（消息没有正文）'}</div>
      {item.ext && (
        <details className="nc-detail-ext">
          <summary>附加数据</summary>
          <pre>{formatExt(item.ext)}</pre>
        </details>
      )}
      <dl className="nc-detail-meta">
        <div><dt>接收时间</dt><dd>{receiveMs ? new Date(receiveMs).toLocaleString() : '—'}</dd></div>
        {item.levelCode && <div><dt>级别</dt><dd>{item.levelCode}</dd></div>}
        <div><dt>事件编码</dt><dd title={item.eventCode}>{item.eventCode || '—'}</dd></div>
        {item.eventSourceCode && <div><dt>事件来源</dt><dd>{item.eventSourceCode}</dd></div>}
        {item.businessId && <div><dt>业务 ID</dt><dd>{item.businessId}</dd></div>}
      </dl>
      <footer>{item.read ? '已读' : '未读'} · 已自动同步到我的收件箱</footer>
    </article>
  )
}

function formatExt(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}
