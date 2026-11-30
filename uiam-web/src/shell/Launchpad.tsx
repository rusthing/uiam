/**
 * 启动台：全屏毛玻璃 + 搜索 + 自适应网格。
 *
 * 应用按打开次数降序（同次数保持注册顺序），用得多的排前面。
 * 搜索匹配名字和描述两处——「发布」这个词不在应用名里，但在「网关配置」的描述里，
 * 按描述匹配能让「我想发布配置」这种意图也能搜到。
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { AppTile } from '../apps/AppTile'
import { cx } from '../components/ui'
import { useAppsByUsage } from '../lib/app-usage'
import { useShell } from './state'

export function Launchpad() {
  const shell = useShell()
  const apps = useAppsByUsage()
  const [q, setQ] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (shell.launchpad) {
      setQ('')
      // 打开就聚焦，键盘直接可搜（Esc 在 Desktop 里统一处理）
      window.setTimeout(() => inputRef.current?.focus(), 30)
    }
  }, [shell.launchpad])

  const kw = q.trim().toLowerCase()
  // apps 已经按打开次数降序，搜索只是在这个顺序上做过滤
  const list = apps.filter(
    (a) =>
      !kw ||
      a.name.toLowerCase().includes(kw) ||
      a.desc.toLowerCase().includes(kw) ||
      a.id.includes(kw),
  )

  return (
    <div
      className={cx('launchpad', shell.launchpad && 'show')}
      onClick={(e) => {
        if (e.target === e.currentTarget) shell.setLaunchpad(false)
      }}
    >
      <input
        ref={inputRef}
        className="lp-search"
        placeholder="搜索"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="lp-grid">
        {list.map((a, i) => (
          <button
            key={a.id}
            className="lp-app"
            style={{ ['--i' as string]: i } as CSSProperties}
            onClick={() => {
              shell.openApp(a.id)
              shell.setLaunchpad(false)
            }}
            title={a.desc}
          >
            <AppTile id={a.id} />
            <span>{a.name}</span>
          </button>
        ))}
        {list.length === 0 && (
          <div
            style={{
              color: 'rgba(255,255,255,.7)',
              fontSize: 13,
              gridColumn: '1 / -1',
              textAlign: 'center',
              padding: 30,
            }}
          >
            没有匹配的应用
          </div>
        )}
      </div>
    </div>
  )
}
