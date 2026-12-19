/**
 * 系统设置：左栏四分区 + 右侧内容，只放**只影响本账号**的东西。
 *
 * 为什么拆成两栏：这些设置的影响范围差别很大——外观只影响本机，桌面布局只影响
 * 自己，应用目录只是排障信息。分区之后左栏直接回答「我在改谁的东西」，不用在
 * 一列长表单里滑过一堆无关开关。
 *
 * 站点身份（名称、图标）已经从这扇窗里移走：它是全局配置，入口只对站点管理员
 * 出现，独立在「平台设置」。这里不再有跨用户写操作，也就没有未保存拦截。
 *
 * 四个分区常驻挂载、用 `hidden` 切换：表单光标与滚动位置在切区后还得在，
 * 否则「切过去看一眼再切回来」就得重填。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cx } from '../components/ui'
import { profileApi, type AdmMe } from '../lib/profile'
import { AccountSection } from './settings/AccountSection'
import { DesktopSection } from './settings/DesktopSection'
import { DiagnosticsSection } from './settings/DiagnosticsSection'
import { GeneralSection } from './settings/GeneralSection'
import { SearchIcon, SectionIcon } from './settings/icons'
import {
  SETTINGS_SECTIONS,
  readSettingsSection,
  saveSettingsSection,
  searchSettings,
  sectionLabel,
  type SettingsEntry,
  type SettingsSectionId,
} from './settings/model'
import './settings/settings.css'

export function SettingsApp({ windowId }: { windowId?: string } = {}) {
  const [section, setSection] = useState<SettingsSectionId>(() => readSettingsSection())
  const [query, setQuery] = useState('')
  const [focusTarget, setFocusTarget] = useState<string | null>(null)

  const [me, setMe] = useState<AdmMe | null>(null)
  const [meError, setMeError] = useState('')
  const [meLoading, setMeLoading] = useState(true)

  const bodyRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<'wide' | 'compact' | 'narrow'>('wide')
  const searchRef = useRef<HTMLInputElement>(null)
  const flashTimer = useRef<number | null>(null)

  // 账号与诊断要展示身份、角色与权限数；读取失败只让这两区显示错误，不影响其他设置
  useEffect(() => {
    let alive = true
    profileApi
      .me()
      .then((value) => {
        if (!alive) return
        setMe(value)
        setMeError('')
      })
      .catch((error: unknown) => {
        if (!alive) return
        setMeError(error instanceof Error ? error.message : '读取当前账号信息失败')
      })
      .finally(() => {
        if (alive) setMeLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const searching = query.trim().length > 0
  const results = useMemo(() => searchSettings(query), [query])
  const active = SETTINGS_SECTIONS.find((item) => item.id === section) ?? SETTINGS_SECTIONS[0]

  const commitSection = useCallback((id: SettingsSectionId) => {
    setSection(id)
    saveSettingsSection(id)
  }, [])

  // 窗口宽度不等于视口宽度，分档只能量自己：980 两栏、820 以下收窄、600 以下顶部横排
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0
      setSize(width < 600 ? 'narrow' : width < 820 ? 'compact' : 'wide')
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // ⌘1–4 切分区、⌘F 聚焦搜索
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      const index = Number(event.key)
      if (Number.isInteger(index) && index >= 1 && index <= SETTINGS_SECTIONS.length) {
        event.preventDefault()
        commitSection(SETTINGS_SECTIONS[index - 1].id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [commitSection])

  // 搜索命中后滚到对应设置项并闪一下，告诉用户「就是这里」
  useEffect(() => {
    if (!focusTarget) return
    const el = bodyRef.current?.querySelector<HTMLElement>(`[data-setting="${focusTarget}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('settings-flash')
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => el.classList.remove('settings-flash'), 1600)
    setFocusTarget(null)
  }, [focusTarget, section])

  useEffect(
    () => () => {
      if (flashTimer.current) window.clearTimeout(flashTimer.current)
    },
    [],
  )

  const pick = (entry: SettingsEntry) => {
    setQuery('')
    commitSection(entry.section)
    setFocusTarget(entry.target)
  }

  return (
    <div className="settings-root" ref={rootRef} data-size={size}>
      <aside className="settings-nav">
        <div className="settings-nav-title">系统设置</div>
        <label className="settings-search">
          <SearchIcon />
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setQuery('')
                event.currentTarget.blur()
              }
              if (event.key === 'Enter' && results.length > 0) pick(results[0])
            }}
            placeholder="搜索设置"
            aria-label="搜索设置项"
            spellCheck={false}
          />
          {searching && (
            <button type="button" className="settings-search-clear" onClick={() => setQuery('')} aria-label="清除搜索">
              ×
            </button>
          )}
        </label>

        <nav className="settings-nav-list" aria-label="设置分区">
          {SETTINGS_SECTIONS.map((item, index) => (
            <button
              key={item.id}
              type="button"
              className={cx('settings-nav-item', !searching && section === item.id && 'on')}
              aria-current={!searching && section === item.id ? 'page' : undefined}
              onClick={() => {
                setQuery('')
                commitSection(item.id)
              }}
            >
              <SectionIcon id={item.id} />
              <span>{item.label}</span>
              <kbd className="settings-kbd">⌘{index + 1}</kbd>
            </button>
          ))}
        </nav>

        <p className="settings-nav-foot">
          这里只放<b>只影响本账号</b>的设置；站点身份在「平台设置」里由管理员统一维护。
        </p>
      </aside>

      <section className="settings-stage">
        <header className="settings-head">
          <div>
            <h2 className="settings-title">{searching ? '搜索结果' : active.label}</h2>
            <p className="settings-subtitle">
              {searching ? `“${query.trim()}” 共 ${results.length} 项` : active.summary}
            </p>
          </div>
          <div className="settings-head-side">
            <kbd className="settings-kbd">⌘F</kbd>
            <span>搜索</span>
          </div>
        </header>

        <div className="settings-body" ref={bodyRef}>
          <div className="settings-results" hidden={!searching}>
            {results.length === 0 ? (
              <p className="settings-empty">
                没有匹配「{query.trim()}」的设置项。试试「动效」「组件」「口令」「审计」。
              </p>
            ) : (
              <ul className="settings-result-list">
                {results.map((entry) => (
                  <li key={entry.target}>
                    <button type="button" className="settings-result" onClick={() => pick(entry)}>
                      <span className="settings-result-main">
                        <span className="settings-result-label">{entry.label}</span>
                        {entry.desc && <span className="settings-result-desc">{entry.desc}</span>}
                      </span>
                      <span className="settings-result-section">{sectionLabel(entry.section)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="settings-panel" hidden={searching || section !== 'general'}>
            <GeneralSection />
          </div>
          <div className="settings-panel" hidden={searching || section !== 'desktop'}>
            <DesktopSection windowId={windowId} />
          </div>
          <div className="settings-panel" hidden={searching || section !== 'account'}>
            <AccountSection me={me} loading={meLoading} error={meError} />
          </div>
          <div className="settings-panel" hidden={searching || section !== 'diagnostics'}>
            <DiagnosticsSection me={me} loading={meLoading} error={meError} />
          </div>
        </div>
      </section>
    </div>
  )
}
