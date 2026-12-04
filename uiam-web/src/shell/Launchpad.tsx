/**
 * 启动台：全屏毛玻璃 + 搜索 + 自适应网格。
 *
 * 应用按打开次数降序（同次数保持注册表顺序），用得多的排前面。
 * 搜索匹配名字、描述和编码三处——「发布」这个词不在应用名里，但在「网关配置」的
 * 描述里，按描述匹配能让「我想发布配置」这种意图也能搜到。
 *
 * **按端类型分组**：目录里同时有 web 与移动端 / 平板端时才分组（只有一种端就还是
 * 一整块网格，别为了分组而分组）。移动端 App 也能进这套壳，分组让「这是手机上用的」
 * 一眼可见。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AppTile } from '../apps/AppTile'
import { clientTypeLabel, type AppMeta } from '../apps/meta'
import { loadDirectory, useDirectory } from '../apps/directory'
import { cx } from '../components/ui'
import { useAppsByUsage } from '../lib/app-usage'
import { useShell } from './state'

function LpTile({ app, index }: { app: AppMeta; index: number }) {
  const shell = useShell()
  return (
    <button
      className="lp-app"
      style={{ ['--i' as string]: index } as CSSProperties}
      onClick={() => {
        shell.openApp(app.id)
        shell.setLaunchpad(false)
      }}
      title={app.desc || app.name}
    >
      <AppTile id={app.id} />
      <span>{app.name}</span>
    </button>
  )
}

export function Launchpad() {
  const shell = useShell()
  const apps = useAppsByUsage()
  const directory = useDirectory()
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

  // 端类型 → 应用；只有一种端（或全都没标）时不分组
  const groups = useMemo(() => {
    const byType = new Map<number, AppMeta[]>()
    for (const app of list) {
      const type = app.clientType ?? 1
      const bucket = byType.get(type)
      if (bucket) bucket.push(app)
      else byType.set(type, [app])
    }
    return [...byType.entries()].sort((a, b) => a[0] - b[0])
  }, [list])
  const grouped = groups.length > 1

  // 目录没生效时说明一句：用户看到的是内置清单，不是后台配的那份
  const notice =
    directory.status === 'error'
      ? `应用目录读取失败，当前使用内置清单：${directory.error ?? '未知原因'}`
      : directory.status === 'empty'
        ? '应用目录为空，当前使用内置清单。可在「应用管理」里启用应用后重试。'
        : ''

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
      {notice && (
        <div className="lp-notice">
          <span>{notice}</span>
          <button
            className="lp-notice-btn"
            type="button"
            onClick={() => void loadDirectory()}
            disabled={directory.status === 'loading'}
          >
            {directory.status === 'loading' ? '重载中…' : '重载目录'}
          </button>
        </div>
      )}
      {grouped ? (
        groups.map(([type, groupApps]) => (
          <div className="lp-group" key={type}>
            <div className="lp-group-title">
              {clientTypeLabel(type)}
              <span className="lp-group-count">{groupApps.length}</span>
            </div>
            <div className="lp-grid">
              {groupApps.map((a, i) => (
                <LpTile key={a.id} app={a} index={i} />
              ))}
            </div>
          </div>
        ))
      ) : (
        <div className="lp-grid">
          {list.map((a, i) => (
            <LpTile key={a.id} app={a} index={i} />
          ))}
        </div>
      )}
      {list.length === 0 && (
        <div className="lp-empty">
          {kw ? '没有匹配的应用' : '桌面还没有可用的应用，请联系管理员在「应用管理」里启用。'}
        </div>
      )}
    </div>
  )
}
