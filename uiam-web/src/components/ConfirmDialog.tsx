/**
 * 确认弹窗：删除、回滚这类不可撤销动作都走它。
 *
 * 实现只有一份，在 `@/components/ui/overlay`（frontend-kit 同源）；这里只把老页面的
 * `open/onCancel/onConfirm` 用法翻译成母版的 `options/onClose`，行为、样式、无障碍
 * 全部跟随母版。新代码请直接用 `useConfirm()`。
 *
 * `requireCheck` 用来做「必须明确表态」的闸门——发布/回滚会重启网关时，光点「确定」
 * 太轻了，勾一个复选框才能按下去；文案由调用方给，勾选状态随弹窗生命周期复位。
 */
import { ConfirmDialog as KitConfirmDialog } from './ui/overlay'

export function ConfirmDialog({
  open,
  title,
  description,
  confirmText = '确定',
  cancelText = '取消',
  danger = false,
  requireCheck,
  busy = false,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  description?: React.ReactNode
  confirmText?: string
  cancelText?: string
  danger?: boolean
  /** 需要用户勾选才能确认的文案 */
  requireCheck?: string
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  if (!open) return null
  return (
    <KitConfirmDialog
      options={{
        title,
        description,
        confirmText,
        cancelText,
        tone: danger ? 'danger' : 'primary',
        requireCheck,
        loading: busy,
      }}
      onClose={(confirmed) => {
        if (confirmed) onConfirm()
        else onCancel()
      }}
    />
  )
}
