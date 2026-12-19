/**
 * 系统设置：左栏五分区 + 右侧内容，站点草稿未保存时拦截切区与关窗。
 *
 * 为什么从「一列堆九段」改成两栏：这些设置的影响范围差别很大——外观只影响
 * 本机，站点标题影响登录页和所有人，应用目录只是排障信息。堆在一列里，用户
 * 改一个开关要滑过三段全局配置，也看不出哪一项会「波及别人」。分区之后左栏
 * 直接回答「我在改谁的东西」，全局项（站点）单独一区并在标题上说明。
 *
 * 五个分区常驻挂载、用 `hidden` 切换：站点草稿与表单光标在切区后还得在，
 * 否则「切过去看一眼再切回来」就得重填。真正会丢状态的路径只有关窗，
 * 那由 `shell/closeGuard` 拦一道。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { cx } from '../components/ui'
import { profileApi, type AdmMe } from '../lib/profile'
import { clearWindowCloseGuard, setWindowCloseGuard } from '../shell/closeGuard'
import { useShellActions } from '../shell/state'
import { AccountSection } from './settings/AccountSection'
import { DesktopSection } from './settings/DesktopSection'
import { DiagnosticsSection } from './settings/DiagnosticsSection'
import { GeneralSection } from './settings/GeneralSection'
import { SiteSection } from './settings/SiteSection'
import { SearchIcon, SectionIcon } from './settings/icons'
import {
  SETTINGS_SECTIONS,
  readSettingsSection,
  saveSettingsSection,
  searchSettings,
  sectionLabel,
  siteCapabilityFromUrns,
  type SettingsEntry,
  type SettingsSectionId,
} from './settings/model'
import './settings/settings.css'

export function SettingsApp({ windowId }: { windowId?: string } = {}) {
  const [section, setSection] = useState<SettingsSectionId>(() => readSettingsSection())
  const [query, setQuery] = useState('')
  const [siteDirty, setSiteDirty] = useState(false)
  /** 递增即要求站点分区丢弃草稿，回到已保存值 */
  const [discardTick, setDiscardTick] = useState(0)
  const [pendingSection, setPendingSection] = useState<SettingsSectionId | null>(null)
  const [pendingClose, setPendingClose] = useState(false)
  const [focusTarget, setFocusTarget] = useState<string | null>(null)

  const [me, setMe] = useState<AdmMe | null>(null)
  const [meError, setMeError] = useState('')
  const [meLoading, setMeLoading] = useState(true)

  const bodyRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<string | null>(null)
  const [size, setSize] = useState<'wide' | 'compact' | 'narrow'>('wide')
  const searchRef = useRef<HTMLInputElement>(null)
  const flashTimer = useRef<number | null>(null)
  /** 关窗守卫读 ref：它要在事件回调里同步拿到最新脏状态 */
  const dirtyRef = useRef(false)
  dirtyRef.current = siteDirty
  const closingRef = useRef(false)

  const { closeWin } = useShellActions()

  // 权限上下文只读一次：`/adm/auth/me` 在生产已用于个人中心，这里只多取 `permUrns`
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

  const capability = useMemo(() => siteCapabilityFromUrns(me?.permUrns), [me])
  const searching = query.trim().length > 0
  const results = useMemo(() => searchSettings(query), [query])
  const active = SETTINGS_SECTIONS.find((item) => item.id === section) ?? SETTINGS_SECTIONS[0]

  const commitSection = useCallback((id: SettingsSectionId) => {
    setSection(id)
    saveSettingsSection(id)
  }, [])

  const goSection = useCallback(
    (id: SettingsSectionId) => {
      if (id === section) return
      if (dirtyRef.current) {
        setPendingSection(id)
        return
      }
      commitSection(id)
    },
    [commitSection, section],
  )

  const discardAndGo = () => {
    setDiscardTick((tick) => tick + 1)
    setSiteDirty(false)
    if (pendingSection) {
      commitSection(pendingSection)
      setPendingSection(null)
    }
    if (pendingFocus.current) {
      setFocusTarget(pendingFocus.current)
      pendingFocus.current = null
    }
  }

  // 关窗守卫：⌘W、红绿灯、Dock 菜单最后都会走到 closeWin
  useEffect(() => {
    if (!windowId) return
    const guard = () => {
      if (closingRef.current || !dirtyRef.current) return true
      setPendingClose(true)
      return false
    }
    setWindowCloseGuard(windowId, guard)
    return () => clearWindowCloseGuard(windowId, guard)
  }, [windowId])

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

  // ⌘1–5 切分区、⌘F 聚焦搜索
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
        goSection(SETTINGS_SECTIONS[index - 1].id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goSection])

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
    // 搜索跳转也要走未保存拦截，否则「搜一下」就成了绕过草稿确认的后门
    if (dirtyRef.current) {
      pendingFocus.current = entry.target
      setPendingSection(entry.section)
      return
    }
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
                goSection(item.id)
              }}
            >
              <SectionIcon id={item.id} />
              <span>{item.label}</span>
              <kbd className="settings-kbd">⌘{index + 1}</kbd>
            </button>
          ))}
        </nav>

        <p className="settings-nav-foot">
          外观与桌面只影响本账号；<b>站点</b>对登录页和所有用户生效。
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
                没有匹配「{query.trim()}」的设置项。试试「图标」「动效」「口令」「审计」。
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
          <div className="settings-panel" hidden={searching || section !== 'site'}>
            <SiteSection
              capability={capability}
              discardTick={discardTick}
              onDirtyChange={setSiteDirty}
            />
          </div>
          <div className="settings-panel" hidden={searching || section !== 'account'}>
            <AccountSection me={me} loading={meLoading} error={meError} />
          </div>
          <div className="settings-panel" hidden={searching || section !== 'diagnostics'}>
            <DiagnosticsSection me={me} loading={meLoading} error={meError} />
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={pendingSection !== null}
        title="切换分区会丢弃未保存的站点修改"
        description={
          <>
            站点分区还有未保存的标题或图标。切到「{pendingSection ? sectionLabel(pendingSection) : '其他分区'}
            」会回到上一次保存的值。
          </>
        }
        confirmText="丢弃并切换"
        cancelText="留在站点"
        danger
        onCancel={() => {
          pendingFocus.current = null
          setPendingSection(null)
        }}
        onConfirm={discardAndGo}
      />

      <ConfirmDialog
        open={pendingClose}
        title="关闭设置会丢弃未保存的站点修改"
        description="站点标题或图标还没有保存。关闭窗口后草稿会丢失，线上仍是上一次保存的值。"
        confirmText="丢弃并关闭"
        cancelText="继续编辑"
        danger
        onCancel={() => setPendingClose(false)}
        onConfirm={() => {
          closingRef.current = true
          setPendingClose(false)
          if (windowId) closeWin(windowId)
        }}
      />
    </div>
  )
}
