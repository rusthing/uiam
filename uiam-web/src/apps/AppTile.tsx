/**
 * 应用磁贴：随 uiam 的 light / dark 主题换极——浅色是浅染底 + 深墨字形，深色是深染底 + 亮主色字形。
 * Dock / 启动台 / widget 里共用同一份，尺寸交给外层类名。四枚变量由 `meta` 的 `tone` 给出；
 * 目录新应用与个人快捷方式没有字形，用同一极性的名字首字兜底。
 *
 * 图标三级回落：图片地址（adm 目录配了 / 个人快捷方式配了）→ 名字首字（前端没有这个
 * 编码的矢量图）→ 内置矢量图标。首字用 `<span>` 而不是塞进 SVG，是为了让字号跟着
 * `.tile` 的尺寸走（Dock 50px、启动台 68px、组件 34/44px 都只有一条 CSS 规则）。
 *
 * 「有没有矢量图」由 `AppIcon` 的资源表决定，这里不猜：`BUILTIN_APPS` 里的 14 个都有，
 * 目录里新加的业务应用（财务、人事…）没有，走首字兜底，比一个空方块更好认。
 */
import type { CSSProperties } from 'react'
import { APP_MAP, BUILTIN_APPS } from './meta'
import { AppIcon, tileVars } from './AppIcon'
import { cx } from '../components/ui'

const HAS_GLYPH = new Set(BUILTIN_APPS.map((app) => app.id))

export function AppTile({
  id,
  className,
  style,
}: {
  id: string
  className?: string
  style?: CSSProperties
}) {
  const app = APP_MAP[id]
  if (!app) return null
  return (
    <div
      className={cx('tile', className)}
      style={{ ...tileVars(app.tone), ...style }}
    >
      {app.icon ? (
        <img className="tile-img" src={app.icon} alt="" loading="lazy" />
      ) : HAS_GLYPH.has(id) ? (
        <AppIcon id={id} />
      ) : (
        <span className="tile-letter" aria-hidden="true">
          {Array.from(app.name)[0] ?? '?'}
        </span>
      )}
    </div>
  )
}
