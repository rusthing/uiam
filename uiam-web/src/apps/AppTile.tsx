/**
 * 应用磁贴：一块自带材质的宝石——每个应用一个色相，白色字形，亮暗两套主题下长相不变
 *（换极的是外壳，不是应用本体）。Dock / 启动台 / widget 里共用同一份，尺寸交给外层类名；
 * 三段色由 `meta` 的 `tone` 给出，目录新应用与个人快捷方式没有字形，用同一材质上的名字首字兜底。
 *
 * 图标三级回落：图片地址（adm 目录配了 / 个人快捷方式配了）→ 名字首字（前端没有这个
 * 编码的矢量图）→ 内置矢量图标。首字用 `<span>` 而不是塞进 SVG，是为了让字号跟着
 * `.tile` 的尺寸走（Dock 50px、启动台 68px、组件 34/44px 都只有一条 CSS 规则）。
 *
 * 「有没有矢量图」由 `AppIcon` 的资源表决定，这里不猜：`BUILTIN_APPS` 里的 14 个都有，
 * 目录里新加的业务应用（财务、人事…）没有，走首字兜底，比一个空方块更好认。
 */
import type { CSSProperties } from 'react'
import { APP_MAP } from './meta'
import { AppIcon, glyphOf, tileVars } from './AppIcon'
import { cx } from '../components/ui'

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
  // 图片地址优先；没有图片再找矢量字形（内置应用 + 认得出的第三方工具），都没有就退名字首字
  const glyph = app.icon ? undefined : glyphOf(id, app.name)
  return (
    <div
      className={cx('tile', className)}
      style={{ ...tileVars(app.tone), ...style }}
    >
      {app.icon ? (
        <img className="tile-img" src={app.icon} alt="" loading="lazy" />
      ) : glyph ? (
        <AppIcon id={glyph} />
      ) : (
        <span className="tile-letter" aria-hidden="true">
          {Array.from(app.name)[0] ?? '?'}
        </span>
      )}
    </div>
  )
}
