/**
 * 启停开关。
 *
 * 它出现在**卡片右上角**和表格的「状态」列，不出现在新建/编辑表单里——
 * 启停是「这个对象现在参不参与渲染」的即时操作，不该逼人先开表单再保存。
 */
import { cx } from './ui'

export function Switch({
  on,
  onChange,
  label,
  size = 'sm',
  onText,
  offText,
}: {
  on: boolean
  onChange: (next: boolean) => void
  label: string
  size?: 'sm' | 'md'
  /** 开启时写在开关轨道内的文字；不传则按钮保持纯开关（卡片头部用法） */
  onText?: string
  /** 关闭时写在开关轨道内的文字 */
  offText?: string
}) {
  const hasText = onText != null || offText != null
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={on ? '点击停用（不参与渲染）' : '点击启用'}
      className={cx('ui-sw', hasText && 'with-text', size === 'md' && 'md', on && 'on')}
      onClick={(e) => {
        e.stopPropagation()
        onChange(!on)
      }}
    >
      <i />
      {hasText && (
        <span className="ui-sw-text">{on ? (onText ?? label) : (offText ?? label)}</span>
      )}
    </button>
  )
}
