/**
 * 平台设置：站点身份（名称 + 图标）的独立窗口。
 *
 * 为什么不做成「系统设置」里的一个分区：站点是**全局配置**，和主题、桌面摆放
 * 这类「只影响我自己」的偏好不是一回事。放在个人设置里，入口人人可见、只能靠
 * 一行只读横幅解释「你改不了」，权限问题变成了噪音；以后登录页文案、备案号、
 * 默认桌面布局也会长在这里，继续塞会把个人设置撑成第二个大杂烩。
 *
 * 现在它单独成窗，入口也按权限出现：没有 `PUT:/uiam/site` 的账号在 Dock 与
 * 启动台里根本看不到它；万一窗口被旧偏好恢复出来，这里还有一道应用级拦截，
 * 直接说明找谁开权限，而不是把只读表单摊给用户看。
 */
import { useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { profileApi, type AdmMe } from '../../lib/profile'
import { clearWindowCloseGuard, setWindowCloseGuard } from '../../shell/closeGuard'
import { useShellActions } from '../../shell/state'
import { SiteSection } from './SiteSection'
import { siteCapabilityFromUrns } from './model'
import '../settings/settings.css'
import './platform.css'

export function PlatformApp({ windowId }: { windowId?: string } = {}) {
  const [me, setMe] = useState<AdmMe | null>(null)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [pendingClose, setPendingClose] = useState(false)
  const [size, setSize] = useState<'wide' | 'compact' | 'narrow'>('wide')
  const rootRef = useRef<HTMLDivElement>(null)
  const dirtyRef = useRef(false)
  const closingRef = useRef(false)
  dirtyRef.current = dirty

  const { closeWin } = useShellActions()

  useEffect(() => {
    let alive = true
    profileApi
      .me()
      .then((value) => {
        if (alive) setMe(value)
      })
      .catch(() => {
        // 读不到权限就按可编辑处理，由服务端 403 兜底：不做「一次失败就锁死」
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const capability = siteCapabilityFromUrns(me?.permUrns)
  const denied = capability.known && !capability.canModify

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

  // 窗口宽度不等于视口宽度，分档只能量自己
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

  return (
    <div className="settings-root platform-root" ref={rootRef} data-size={size}>
      <section className="settings-stage">
        <header className="settings-head">
          <div>
            <h2 className="settings-title">站点身份</h2>
            <p className="settings-subtitle">
              名称与图标出现在浏览器标签、菜单栏和登录页，保存后对所有人生效。
            </p>
          </div>
          <div className="settings-head-side">
            <span className="platform-scope">全局配置</span>
          </div>
        </header>

        <div className="settings-body">
          {loading ? (
            <p className="platform-loading">正在确认当前账号的站点权限…</p>
          ) : denied ? (
            <div className="platform-denied" role="alert">
              <span className="platform-denied-icon" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                  <rect x="5" y="10" width="14" height="9" rx="2.2" />
                  <path d="M8.5 10V7.6a3.5 3.5 0 0 1 7 0V10" />
                </svg>
              </span>
              <b>这个应用只对站点管理员开放</b>
              <p>
                当前账号没有「站点 → 修改」权限。要改站点名称或图标，请联系管理员在角色里补上该权限，
                重新登录或刷新后这里就会出现。
              </p>
              {windowId && (
                <button type="button" className="btn" onClick={() => closeWin(windowId)}>
                  回到桌面
                </button>
              )}
            </div>
          ) : (
            <SiteSection capability={capability} onDirtyChange={setDirty} />
          )}
        </div>
      </section>

      <ConfirmDialog
        open={pendingClose}
        title="关闭会丢弃未保存的站点修改"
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
