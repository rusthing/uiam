import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cx } from './ui'
import {
  RANGE_PRESETS,
  formatRangeText,
  inputValueOf,
  matchingPreset,
  presetRange,
  rangeIsEmpty,
  rangeIsValid,
  rangeValueFromInput,
  type DateRangeValue,
  type TimePrecision,
} from '../lib/date-range'

/**
 * 统一的时间范围选择器（uiam 版）。
 *
 * 逻辑与交互和 adm-web 的 `src/components/ui/date-range-picker.tsx` 一致：
 * 收起态只占一个按钮，展开后左列快捷区间（悬停即预览）、右侧手填起止且两端互相约束，
 * 清除 / 取消 / 确定齐全，Esc 与点击外部收起。
 *
 * 为什么单独一份：uiam-web 不在 frontend-kit 的受管范围里，设计令牌是 brand / ink-mute /
 * surface-sunken 这一套（没有 accent / sunken / shadow-float），抄改一份比引整套共享母版稳。
 * 母版改了交互语义时，这份要跟着同步。
 */
export interface DateRangePreset {
  label: string
  /** 允许传函数：相对区间（最近 1 小时）在点选时才算，避免面板打开久了区间过期。 */
  value: DateRangeValue | (() => DateRangeValue)
}

export interface DateRangePickerProps {
  value: DateRangeValue
  onChange: (next: DateRangeValue) => void
  /** `date` 选到天；`datetime` 选到分（原生 datetime-local 的分钟精度值）。 */
  precision?: TimePrecision
  /** 业务名，用于触发器与面板的无障碍标签，例如「调用时间」。 */
  label?: string
  disabled?: boolean
  className?: string
  style?: CSSProperties
  placeholder?: string
  presets?: DateRangePreset[]
}

type PanelPosition = Pick<CSSProperties, 'top' | 'left'>

interface Draft {
  start: string
  end: string
}

interface ResolvedPreset {
  key: string
  label: string
  value: DateRangeValue
}

const sameRange = (a: DateRangeValue, b: DateRangeValue) =>
  (a.start ?? '') === (b.start ?? '') && (a.end ?? '') === (b.end ?? '')

/** 面板阴影：uiam 没有 shadow-float 令牌，这里直接给一层玻璃感的浮层阴影。 */
const FLOAT_SHADOW = '0 14px 38px rgba(18, 18, 28, 0.18), 0 2px 8px rgba(18, 18, 28, 0.06)'

function IconCalendar({ size = 14 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="4" width="18" height="17" rx="2.5" />
      <path d="M3 9.5h18M8 2.5v4M16 2.5v4M7 13.5h3M14 13.5h3" />
    </svg>
  )
}

function IconCaret({ size = 12 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

function IconCloseMark({ size = 12 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  )
}

export function DateRangePicker({
  value,
  onChange,
  precision = 'date',
  label,
  disabled = false,
  className,
  style,
  placeholder = '全部时间',
  presets,
}: DateRangePickerProps) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<PanelPosition | null>(null)
  const [draft, setDraft] = useState<Draft>({ start: '', end: '' })
  /** 悬停快捷项时在输入框里预览；点选后才真正生效。 */
  const [preview, setPreview] = useState<DateRangeValue | null>(null)

  const datetime = precision === 'datetime'
  const inputType = datetime ? 'datetime-local' : 'date'
  const text = formatRangeText(value, precision)
  const active = !rangeIsEmpty(value)

  const resolve = (preset: DateRangePreset): DateRangeValue =>
    typeof preset.value === 'function' ? preset.value() : preset.value
  const custom: ResolvedPreset[] = (presets ?? []).map((preset, index) => ({
    key: `custom-${index}`,
    label: preset.label,
    value: resolve(preset),
  }))
  const builtin: ResolvedPreset[] = RANGE_PRESETS.map((preset) => ({
    key: preset.key,
    label: preset.label,
    value: presetRange(preset.key, new Date(), precision),
  }))

  const openPanel = () => {
    if (disabled) return
    const node = triggerRef.current
    if (!node) return
    setDraft({ start: inputValueOf(value.start, precision), end: inputValueOf(value.end, precision) })
    setPreview(null)
    const rect = node.getBoundingClientRect()
    // 面板约 320px 高：下方放不下、上方更宽裕时向上翻。
    const height = 320
    const flip = rect.bottom + 6 + height > window.innerHeight && rect.top > height + 24
    const left = Math.min(rect.left, Math.max(8, window.innerWidth - 420))
    setPosition(flip ? { top: Math.max(8, rect.top - 6 - height), left } : { top: rect.bottom + 6, left })
    setOpen(true)
  }

  const closeAndFocus = () => {
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  const apply = (next: DateRangeValue) => {
    const normalized: DateRangeValue = {}
    if (next.start) normalized.start = next.start
    if (next.end) normalized.end = next.end
    onChange(normalized)
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  const typed: DateRangeValue = {
    start: rangeValueFromInput(draft.start, precision),
    end: rangeValueFromInput(draft.end, precision),
  }
  const current = preview ?? typed
  const invalid = !rangeIsValid(current)
  const activeKey =
    custom.find((preset) => sameRange(preset.value, typed))?.key ??
    (matchingPreset(typed, new Date(), precision)
      ? `builtin-${matchingPreset(typed, new Date(), precision)}`
      : null)

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => panelRef.current?.focus({ preventScroll: true }), 0)
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 面板可能开在弹窗里：Esc 只收面板，不把底层弹窗一起关掉。
      event.stopPropagation()
      closeAndFocus()
    }
    const onDismiss = () => setOpen(false)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('scroll', onDismiss, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [open])

  const renderPreset = (preset: ResolvedPreset, selected: boolean) => (
    <button
      key={preset.key}
      type="button"
      role="option"
      aria-selected={selected}
      onMouseEnter={() => setPreview(preset.value)}
      onMouseLeave={() => setPreview((currentPreview) => (currentPreview && sameRange(currentPreview, preset.value) ? null : currentPreview))}
      onFocus={() => setPreview(preset.value)}
      onBlur={() => setPreview((currentPreview) => (currentPreview && sameRange(currentPreview, preset.value) ? null : currentPreview))}
      onClick={() => apply(preset.value)}
      className={cx(
        'rounded-md px-1.5 py-1.5 text-left text-[12.5px] transition-colors',
        selected ? 'bg-brand-soft text-brand' : 'text-ink-soft hover:bg-surface-hover hover:text-ink',
      )}
    >
      {preset.label}
    </button>
  )

  const inputClass =
    'h-8 w-full rounded-md border border-line-strong bg-surface px-2 text-[12.5px] text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/15'

  return (
    <>
      <div className={cx('inline-flex shrink-0 items-center', className)} style={style}>
        {label && <span className="mr-1.5 whitespace-nowrap text-[11.5px] text-ink-mute">{label}</span>}
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={label ? `${label}：${text || placeholder}` : text || placeholder}
          title={text ? `${label ? `${label} ` : ''}${text}（点击修改）` : `${label ?? '时间范围'}：全部时间（点击选择）`}
          onClick={() => (open ? closeAndFocus() : openPanel())}
          className={cx(
            'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] transition-colors',
            'focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/15',
            active
              ? 'border-brand-line bg-brand-soft text-ink'
              : 'border-line-strong bg-surface text-ink-mute hover:text-ink',
            open && 'border-brand ring-2 ring-brand/15',
            active && !disabled && '-mr-px rounded-r-none',
            disabled && 'cursor-not-allowed opacity-50',
          )}
        >
          <span className={active ? 'text-brand' : 'text-ink-mute'}>
            <IconCalendar size={14} />
          </span>
          <span className={cx('whitespace-nowrap tabular-nums', active ? 'text-ink' : 'text-ink-mute')}>
            {text || placeholder}
          </span>
          <span className={cx('text-ink-mute transition-transform', open && 'rotate-180')}>
            <IconCaret size={12} />
          </span>
        </button>
        {active && !disabled && (
          <button
            type="button"
            aria-label={label ? `清除${label}` : '清除时间范围'}
            title="清除时间范围"
            onClick={() => onChange({})}
            className="inline-flex h-8 items-center rounded-r-lg border border-brand-line bg-brand-soft px-1.5 text-ink-mute transition-colors hover:bg-surface-hover hover:text-ink focus-visible:border-brand focus-visible:outline-none"
          >
            <IconCloseMark size={12} />
          </button>
        )}
      </div>

      {open &&
        position &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={label ? `${label}时间范围` : '选择时间范围'}
            tabIndex={-1}
            style={{ ...position, boxShadow: FLOAT_SHADOW }}
            className="fixed z-[58] w-[404px] rounded-xl border border-line bg-surface p-2.5 outline-none"
          >
            <div className="flex gap-2.5">
              <div className="w-[112px] shrink-0 overflow-y-auto border-r border-line/70 pr-1.5" style={{ maxHeight: 268 }}>
                <div className="px-1.5 pb-1 text-[11px] font-semibold text-ink-mute">快捷选择</div>
                <div role="listbox" aria-label="快捷时间范围" className="flex flex-col">
                  {custom.map((preset) => renderPreset(preset, activeKey === preset.key))}
                  {custom.length > 0 && <div className="my-1 border-t border-line/70" />}
                  {builtin.map((preset) => renderPreset(preset, activeKey === preset.key))}
                </div>
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <label className="flex items-center gap-2 text-[11.5px] text-ink-mute">
                  <span className="w-8 shrink-0">开始</span>
                  <input
                    type={inputType}
                    step={datetime ? 60 : undefined}
                    aria-label={label ? `${label}开始` : '开始时间'}
                    value={preview ? inputValueOf(preview.start, precision) : draft.start}
                    max={preview ? undefined : draft.end || undefined}
                    onChange={(event) => {
                      setPreview(null)
                      setDraft((currentDraft) => ({ ...currentDraft, start: event.target.value }))
                    }}
                    className={inputClass}
                  />
                </label>
                <label className="flex items-center gap-2 text-[11.5px] text-ink-mute">
                  <span className="w-8 shrink-0">结束</span>
                  <input
                    type={inputType}
                    step={datetime ? 60 : undefined}
                    aria-label={label ? `${label}结束` : '结束时间'}
                    value={preview ? inputValueOf(preview.end, precision) : draft.end}
                    min={preview ? undefined : draft.start || undefined}
                    onChange={(event) => {
                      setPreview(null)
                      setDraft((currentDraft) => ({ ...currentDraft, end: event.target.value }))
                    }}
                    className={inputClass}
                  />
                </label>

                <div className={cx('min-h-[18px] text-[11.5px]', invalid ? 'text-danger' : 'text-ink-mute')}>
                  {invalid ? '结束时间不能早于开始时间' : '只填一端表示单边条件'}
                </div>

                <div className="mt-auto flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDraft({ start: '', end: '' })
                      setPreview(null)
                    }}
                    className="rounded-md px-2 py-1 text-[12px] text-ink-mute transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    清除
                  </button>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={closeAndFocus}
                      className="rounded-md border border-line-strong px-2.5 py-1 text-[12px] text-ink-soft transition-colors hover:bg-surface-hover"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={invalid}
                      onClick={() => apply(current)}
                      className={cx(
                        'rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors',
                        invalid ? 'cursor-not-allowed bg-surface-sunken text-ink-mute' : 'bg-brand text-white hover:opacity-90',
                      )}
                    >
                      确定
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
