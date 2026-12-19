/**
 * 顶栏待办入口：跨应用“需要我办的事”。
 *
 * 只读聚合 smw 的任务台账：角标取 `/smw/inbox/counts`，展开时拉一页明细。点一条任务
 * 直接落到工作流里对应的办理位置——待办本身不复制状态，也就不存在“这里点了已办、
 * 流程那边还没动”的两套账。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../components/ui'
import { APP_MAP } from '../apps/meta'
import { myTodos, useMyTodos, type TodoItem } from '../lib/myTodos'
import { todoDue } from '../lib/todo-due'
import { useShellActions } from './state'

const CHECK_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 5h11a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H8" />
    <path d="M5 5.5 3.5 7 2 5.5" />
    <path d="M2 12h6M2 18h6" />
  </svg>
)

function appLabel(code: string): string {
  return APP_MAP[code]?.name ?? code
}

export function TodoCenter() {
  const state = useMyTodos()
  const { navigateWin } = useShellActions()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const badge = state.pending + state.claimed

  useEffect(() => {
    if (!open) return
    void myTodos.refreshList()
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      btnRef.current?.focus()
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const close = () => {
    setOpen(false)
    btnRef.current?.focus()
  }

  /** 一条任务落进工作流的任务页；具体任务由 URL 参数指定，工作流自己开详情 */
  const openTask = useCallback(
    (item: TodoItem) => {
      navigateWin('smw', `/tasks?app=${encodeURIComponent(item.appCode)}&task=${encodeURIComponent(item.id)}`)
      setOpen(false)
    },
    [navigateWin],
  )

  const groups = state.counts.filter((app) => app.pending + app.claimed > 0)
  const rows = state.items

  return (
    <div className="mb-notifications" ref={rootRef}>
      <button
        ref={btnRef}
        className={cx('mb-status mb-bell', open && 'on')}
        onClick={() => (open ? close() : setOpen(true))}
        title={badge ? `${badge} 项待办` : '待办'}
        aria-label={badge ? `待办，${badge} 项待处理` : '待办'}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {CHECK_ICON}
        {badge > 0 && <span className="mb-badge">{badge > 99 ? '99+' : badge}</span>}
      </button>

      {open && (
        <section className="nc-pop" role="dialog" aria-label="待办面板">
          <header className="nc-pop-head">
            <div className="nc-pop-heading">
              <strong>待办</strong>
              <span>{badge ? `${badge} 项待处理` : '没有待办'}</span>
            </div>
            <div className="nc-pop-head-actions">
              <button
                className="nc-icon-btn"
                onClick={() => void myTodos.refreshList()}
                title="立即刷新"
                aria-label="立即刷新待办"
                disabled={state.refreshing}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.7" /><path d="M20 4v7h-7" /></svg>
              </button>
              <button className="nc-icon-btn" onClick={close} aria-label="关闭待办面板">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </div>
          </header>

          {state.error && <div className="nc-error" role="alert">{state.error}</div>}

          <div className="nc-pop-body">
            {!state.available && rows.length === 0 ? (
              <div className="nc-empty nc-empty-small">
                <span>{CHECK_ICON}</span>
                <b>待办服务暂不可用</b>
                <p>工作流服务没连上，稍后再试；本面板不会拿缓存糊弄你。</p>
                <button className="nc-btn nc-btn-primary" onClick={() => void myTodos.refreshList()}>重新连接</button>
              </div>
            ) : state.loading && rows.length === 0 ? (
              <div className="nc-loading" aria-label="正在加载待办"><span /><span /><span /></div>
            ) : rows.length === 0 ? (
              <div className="nc-empty nc-empty-small">
                <span>{CHECK_ICON}</span>
                <b>没有需要你办的事</b>
                <p>新任务到达时会出现在这里，也会在顶栏亮起数字。</p>
              </div>
            ) : (
              groups.map((group) => {
                const list = rows.filter((item) => item.appCode === group.appCode)
                return (
                  <div key={group.appCode} style={{ padding: '2px 0 6px' }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '6px 14px 4px',
                        fontSize: 11,
                        letterSpacing: '.04em',
                        opacity: 0.7,
                      }}
                    >
                      <span>{appLabel(group.appCode)}</span>
                      <span>
                        {group.pending > 0 && `待签收 ${group.pending}`}
                        {group.pending > 0 && group.claimed > 0 && ' · '}
                        {group.claimed > 0 && `已签收 ${group.claimed}`}
                      </span>
                    </div>
                    {list.map((item) => {
                      const due = todoDue(item.dueMs)
                      return (
                        <button
                          key={item.id}
                          onClick={() => openTask(item)}
                          style={{
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            padding: '8px 14px',
                            border: 0,
                            background: 'transparent',
                            cursor: 'pointer',
                            color: 'inherit',
                            font: 'inherit',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <strong style={{ fontSize: 13, fontWeight: 600 }}>{item.taskName}</strong>
                            {due && (
                              <em style={{ fontSize: 11, fontStyle: 'normal', opacity: due.late ? 1 : 0.65, color: due.late ? 'var(--danger, #e5484d)' : 'inherit' }}>
                                {due.text}
                              </em>
                            )}
                          </div>
                          <div style={{ fontSize: 11.5, opacity: 0.66, marginTop: 2 }}>
                            {item.processKey}
                            {item.businessKey ? ` · 单据 ${item.businessKey}` : ''}
                            {` · ${item.status === 1 ? '待签收' : '已签收'}`}
                          </div>
                        </button>
                      )
                    })}
                    {list.length === 0 && (
                      <div style={{ padding: '2px 14px 6px', fontSize: 11.5, opacity: 0.55 }}>这一组暂无明细</div>
                    )}
                  </div>
                )
              })
            )}
            {rows.length >= 20 && (
              <div style={{ padding: '2px 14px 10px', fontSize: 11.5, opacity: 0.55 }}>
                只显示最近 20 条，其余请在任务页按应用筛选查看。
              </div>
            )}
          </div>

          <footer className="nc-pop-foot">
            <button
              className="nc-pop-all"
              onClick={() => {
                navigateWin('smw', '/tasks')
                setOpen(false)
              }}
            >
              打开工作流任务页
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
          </footer>
        </section>
      )}
      {createPortal(<span className="sr-only" aria-live="polite">{badge ? `${badge} 项待办` : ''}</span>, document.body)}
    </div>
  )
}
