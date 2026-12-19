/**
 * 顶栏：左边是**站点自己的**图标与标题，右边是真正有行为的入口。
 *
 * 这里曾经是苹果 logo +「访达」+ 文件/编辑/显示/前往/窗口/帮助 的仿 macOS 菜单，
 * 其中五项点了没有任何反应；右侧还挂着 wifi / 电池 / 搜索三个装饰图标。这是统一
 * 身份认证平台的桌面，不是 Mac 桌面模拟器，就把「点了不做事」的东西全部拿掉：
 * 品牌区改成可配置的站点身份，右侧只留编辑桌面、外观切换、流畅模式和时钟。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { currentTheme, subscribeTheme, toggleTheme } from '../lib/theme'
import { currentEffects, subscribeEffects, toggleEffects } from '../lib/effects'
import {
  currentDesktopFullscreen,
  subscribeDesktopFullscreen,
  toggleDesktopFullscreen,
} from '../lib/fullscreen'
import { useToast } from '../components/Toast'
import { Modal } from '../components/ui'
import { PersonalCredentialsSection } from '../apps/PersonalCredentialsSection'
import { useAuth } from '../lib/auth-context'
import { siteIconPath, siteIconSrc, useSiteConfig } from '../lib/site'
import { APP_MAP, useRegistryVersion } from '../apps/meta'
import { cx } from '../components/ui'
import { useShell } from './state'
import { NotificationCenter } from './NotificationCenter'
import { TodoCenter } from './TodoCenter'

const SUN = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
  >
    <circle cx="12" cy="12" r="4.2" />
    <path d="M12 2.6v2.2M12 19.2v2.2M21.4 12h-2.2M4.8 12H2.6M18.6 5.4l-1.6 1.6M7 17l-1.6 1.6M18.6 18.6L17 17M7 7L5.4 5.4" />
  </svg>
)

const MOON = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M20.5 14.3A8.5 8.5 0 0 1 9.7 3.5a8.5 8.5 0 1 0 10.8 10.8Z" />
  </svg>
)

const EXPAND = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10 10 4 4M4 4h6M4 4v6" />
    <path d="M14 14l6 6M20 20h-6M20 20v-6" />
  </svg>
)

const COLLAPSE = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 4 11 11M11 11H5M11 11V5" />
    <path d="M20 20 13 13M13 13h6M13 13v6" />
  </svg>
)

const BOLT = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M13.2 3 6.2 13.1h4.4l-1 7.9 7.2-10.3h-4.5z" />
  </svg>
)

function clockText() {
  const d = new Date()
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
  const p = (n: number) => (n < 10 ? `0${n}` : String(n))
  return `${d.getMonth() + 1}月${d.getDate()}日 ${wd} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 对齐到下一分钟刷新，不是每 20s 无脑刷一次——时钟不会漂在分钟边界外 */
function useClock() {
  const [now, setNow] = useState(clockText)
  useEffect(() => {
    let timer: number
    const tick = () => {
      setNow(clockText())
      const d = new Date()
      timer = window.setTimeout(tick, (60 - d.getSeconds()) * 1000 - d.getMilliseconds() + 20)
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [])
  return now
}

/** 顶栏右上角的账户菜单：唯一承载用户信息与个人操作的地方 */
function AccountMenu() {
  const { session, logout } = useAuth()
  const shell = useShell()
  const [open, setOpen] = useState(false)
  const [credentialsOpen, setCredentialsOpen] = useState(false)
  const [credentialsBusy, setCredentialsBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const displayName = session?.nickName || session?.name || '账号'
  const avatar = session?.accountAvatar

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const openProfile = () => {
    setOpen(false)
    // 个人中心是外壳自带的独立应用，不再跳 adm 的 /profile
    shell.openApp('profile')
  }

  const openCredentials = () => {
    setOpen(false)
    // 凭证清理是所有目录用户的自助能力，不依赖是否被授予完整“系统设置”应用。
    setCredentialsOpen(true)
  }

  const doLogout = async () => {
    if (busy) return
    setBusy(true)
    try {
      await logout()
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-account" ref={rootRef}>
      <button
        className={`mb-status mb-user${open ? ' on' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title={`当前登录：${displayName}`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <AccountAvatar src={avatar} name={displayName} />
        <span className="mb-user-name">{displayName}</span>
        <IconCaret />
      </button>

      {open && (
        <div className="mb-account-pop" role="menu">
          <div className="mb-account-head">
            <AccountAvatar src={avatar} name={displayName} large />
            <span className="mb-account-id">
              <strong>{displayName}</strong>
              <small>用户 ID {session?.userId ?? '—'}</small>
            </span>
          </div>
          <div className="mb-account-sep" />
          <button className="mb-account-item" role="menuitem" onClick={openCredentials}>
            <IconKey /> 我的应用凭证
          </button>
          <button className="mb-account-item" role="menuitem" onClick={openProfile}>
            <IconUser /> 个人中心 / 修改口令
          </button>
          <div className="mb-account-sep" />
          <button
            className="mb-account-item danger"
            role="menuitem"
            onClick={() => void doLogout()}
            disabled={busy}
            aria-busy={busy}
          >
            <IconPower /> {busy ? '正在退出…' : '退出登录'}
          </button>
        </div>
      )}

      <Modal
        open={credentialsOpen}
        onClose={() => setCredentialsOpen(false)}
        title="我的应用凭证"
        description="管理本人在各应用中的密码或 token；秘密不会回显。"
        width={720}
        busy={credentialsBusy}
        footer={(
          <button
            className="btn btn-sm"
            onClick={() => setCredentialsOpen(false)}
            disabled={credentialsBusy}
          >
            {credentialsBusy ? '请求进行中…' : '关闭'}
          </button>
        )}
      >
        {credentialsOpen && <PersonalCredentialsSection onBusyChange={setCredentialsBusy} />}
      </Modal>
    </div>
  )
}

function IconKey() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 9-9M16 7l3 3M18 5l3 3" />
    </svg>
  )
}

/**
 * 顶栏头像：有账号头像就画图，没有（或图挂了）回落到首字。
 *
 * 图走 `/oss-rs-svr/oss/file/preview/...`，同源请求自动带登录 Cookie，
 * 网关按登录态放行；对象被删或 oss-rs-svr 重启中会 4xx，此时退回首字，
 * 不留一个破图占位。
 */
function AccountAvatar({ src, name, large }: { src?: string; name: string; large?: boolean }) {
  const [failed, setFailed] = useState(false)
  const cls = `mb-avatar${large ? ' lg' : ''}`
  if (src && !failed) {
    return (
      <img
        className={`${cls} img`}
        src={src}
        alt=""
        onError={() => setFailed(true)}
      />
    )
  }
  return <span className={cls}>{(name || 'U').slice(0, 1).toUpperCase()}</span>
}

function IconCaret() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}
function IconUser() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="3.6" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  )
}
function IconPower() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M12 3v9" />
      <path d="M7.5 6.5a7 7 0 1 0 9 0" />
    </svg>
  )
}

export function MenuBar() {
  const shell = useShell()
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, currentTheme)
  const full = useSyncExternalStore(
    subscribeDesktopFullscreen,
    currentDesktopFullscreen,
    currentDesktopFullscreen,
  )
  const fx = useSyncExternalStore(subscribeEffects, currentEffects, currentEffects)
  const toast = useToast()
  const site = useSiteConfig()
  const themeRef = useRef<HTMLButtonElement>(null)
  const now = useClock()
  const path = siteIconPath(site.icon)
  // 平台设置按权限出现；目录或权限变化后要重新判断品牌区该开哪扇窗
  useRegistryVersion()

  const openSiteSettings = () => {
    if (APP_MAP['platform']) {
      shell.openApp('platform')
      return
    }
    toast.info('站点身份由管理员在「平台设置」里统一维护；外观与桌面在「系统设置」里')
  }

  return (
    <div className="menubar">
      <div className="mb-left">
        <button
          className="mb-brand"
          onClick={openSiteSettings}
          title="站点设置：图标与标题"
          aria-label={`${site.name}，打开站点设置`}
        >
          {path ? (
            <svg className="mb-brand-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d={path} />
            </svg>
          ) : (
            <img className="mb-brand-icon" src={siteIconSrc(site.icon)} alt="" />
          )}
          <span className="mb-brand-name">{site.name}</span>
        </button>
      </div>

      <div className="mb-right">
        <button
          className={`mb-status mb-act${shell.editing ? ' on' : ''}`}
          onClick={() => shell.setEditing(!shell.editing)}
          title={shell.editing ? '退出编辑（Esc）' : '编辑桌面上的组件'}
        >
          {shell.editing ? '完成' : '编辑桌面'}
        </button>
        <button
          ref={themeRef}
          className="mb-status"
          onClick={() => toggleTheme(themeRef.current)}
          title={theme === 'dark' ? '切换到浅色' : '切换到深色'}
          aria-label="切换外观"
        >
          {theme === 'dark' ? SUN : MOON}
        </button>
        <button
          className={cx('mb-status', full && 'on')}
          onClick={() => {
            // 整页全屏，不是窗口最大化；这台浏览器不给就直说，别让按钮点了没反应
            if (!toggleDesktopFullscreen()) {
              toast.error('这台浏览器不允许网页全屏，可用系统全屏快捷键（⌃⌘F 或 F11）')
            }
          }}
          title={full ? '退出全屏（Esc）' : '全屏显示桌面'}
          aria-label={full ? '退出全屏' : '全屏显示桌面'}
          aria-pressed={full}
        >
          {full ? COLLAPSE : EXPAND}
        </button>
        {/* 流畅模式：只关「按帧 / 按大面积付账」的那几处（连线滚动、窗口几何过渡、
            运行时模糊、编辑态抖动、整页主题扩散），清单见 index.css 末尾。
            按钮是开关不是菜单——用户卡的时候没耐心点开下拉再选一项。
            文案走 toast：关掉的那一刻画面本来就不会动，没有反馈会以为点了个寂寞。 */}
        <button
          className={cx('mb-status', fx === 'lite' && 'on')}
          onClick={() => {
            const next = toggleEffects()
            if (next === 'lite') {
              toast.info('已切到流畅模式：连线滚动、窗口几何动画与运行时模糊已关闭')
            } else {
              toast.info('已恢复动效与模糊')
            }
          }}
          title={
            fx === 'lite'
              ? '恢复动效与模糊'
              : '关闭动效与模糊（连线滚动、窗口缩放过渡、毛玻璃）'
          }
          aria-label={fx === 'lite' ? '恢复动效与模糊' : '关闭动效与模糊'}
          aria-pressed={fx === 'lite'}
        >
          {BOLT}
        </button>
        <TodoCenter />
        <NotificationCenter />
        <AccountMenu />
        <div className="mb-clock">{now}</div>
      </div>
    </div>
  )
}
