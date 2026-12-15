/**
 * 轻量提示：右下角堆叠，4 秒自动消失。
 *
 * 用 context 而不是 window 事件，是为了让「谁弹的提示」在类型上就能看出来；
 * 发布/回滚这类操作的结果必须原样展示服务端 `msg`（里面写着「已跳过」「要重启」
 * 这类结论），所以 toast 只负责显示，不做任何措辞加工。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { IconAlert, IconCheck, IconInfo, IconClose } from './icons'
import { cx } from './ui'

type ToastKind = 'success' | 'error' | 'info'

interface ToastAction {
  label: string
  onClick: () => void
}

interface ToastItem {
  id: number
  kind: ToastKind
  message: string
  title?: string
  action?: ToastAction
  alarm?: boolean
  duration: number
}

interface ToastOptions {
  title?: string
  action?: ToastAction
  /** 报警通知使用与错误一致的语义色，但不改变普通操作提示的角色。 */
  tone?: 'default' | 'alarm'
  /** 默认 4.2 秒；错误 7 秒。通知等需要阅读的内容可单独延长。 */
  duration?: number
}

interface ToastApi {
  success: (message: string) => void
  error: (message: string) => void
  info: (message: string, options?: ToastOptions) => void
}

const ToastContext = createContext<ToastApi | null>(null)

let seq = 0

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const push = useCallback(
    (kind: ToastKind, message: string, options?: ToastOptions) => {
      // 空消息直接丢弃：会话失效时请求层抛的就是空消息，锁屏过程不该有浮层
      if (!message.trim()) return
      const id = ++seq
      const duration = options?.duration ?? (kind === 'error' ? 7000 : 4200)
      setItems((prev) => [...prev.slice(-3), {
        id,
        kind,
        message,
        title: options?.title,
        action: options?.action,
        alarm: options?.tone === 'alarm',
        duration,
      }])
    },
    [],
  )

  const api = useMemo<ToastApi>(
    () => ({
      success: (m) => push('success', m),
      error: (m) => push('error', m),
      info: (m, options) => push('info', m, options),
    }),
    [push],
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div className="pointer-events-none fixed bottom-[86px] left-1/2 z-[9850] flex w-[min(560px,calc(100vw-40px))] -translate-x-1/2 flex-col gap-2">
          {items.map((item) => (
            <ToastItemView key={item.id} item={item} onClose={() => remove(item.id)} />
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}

function ToastItemView({ item, onClose }: { item: ToastItem; onClose: () => void }) {
  const [paused, setPaused] = useState(false)
  const remaining = useRef(item.duration)
  const startedAt = useRef(Date.now())

  useEffect(() => {
    if (paused) return
    startedAt.current = Date.now()
    const timer = window.setTimeout(onClose, remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current))
    }
  }, [paused, onClose])

  return (
    <div
      className={cx(
        'toast-item pointer-events-auto pop-in flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed shadow-lg',
        item.kind === 'success' &&
          'border-[color-mix(in_srgb,var(--ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ok-soft)_92%,var(--surface-strong))] text-ink',
        item.kind === 'error' &&
          'border-[color-mix(in_srgb,var(--danger)_38%,transparent)] bg-[color-mix(in_srgb,var(--danger-soft)_92%,var(--surface-strong))] text-ink',
        item.kind === 'info' && !item.alarm && 'border-line bg-surface-strong text-ink',
        item.kind === 'info' && item.alarm &&
          'border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger-soft)_88%,var(--surface-strong))] text-ink',
      )}
      role={item.kind === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false)
      }}
    >
      <span
        className={cx(
          'mt-0.5 shrink-0',
          item.kind === 'success' && 'text-ok',
          item.kind === 'error' && 'text-danger',
          item.kind === 'info' && !item.alarm && 'text-brand',
          item.kind === 'info' && item.alarm && 'text-danger',
        )}
      >
        {item.kind === 'success' ? (
          <IconCheck size={15} />
        ) : item.kind === 'error' || item.alarm ? (
          <IconAlert size={15} />
        ) : (
          <IconInfo size={15} />
        )}
      </span>
      <div className="min-w-0 flex-1">
        {item.title && <b className="toast-title">{item.title}</b>}
        <p className="whitespace-pre-wrap break-words">{item.message}</p>
      </div>
      {item.action && (
        <button
          type="button"
          className="toast-action shrink-0 self-center"
          onClick={() => {
            item.action?.onClick()
            onClose()
          }}
        >
          {item.action.label}
        </button>
      )}
      <button
        className="-mr-1 shrink-0 text-ink-mute transition-colors hover:text-ink"
        onClick={onClose}
        aria-label="关闭提示"
      >
        <IconClose size={13} />
      </button>
    </div>
  )
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用')
  return ctx
}
