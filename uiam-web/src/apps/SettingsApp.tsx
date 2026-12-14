/**
 * 系统设置：外观、操作者、桌面布局。
 *
 * 「操作者 ID」看着像个开发期临时物，但它决定审计字段 `creater_id` 落在谁头上，
 * 所以放在设置里而不是藏在某个表单里——一期没有登录，这是唯一能说明「谁改的」
 * 的东西。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  api,
  getOperatorId,
  OSS_API_BASE,
  setOperatorId,
  uploadSiteIcon,
} from '../lib/api'
import { currentTheme, subscribeTheme, toggleTheme } from '../lib/theme'
import {
  applyRemoteSiteConfig,
  SITE_ICONS,
  siteIconPath,
  siteIconSrc,
  useSiteConfig,
} from '../lib/site'
import { APP_MAP } from './meta'
import { CustomAppsSection } from './CustomAppsSection'
import { DirectorySection } from './DirectorySection'
import { PersonalCredentialsSection } from './PersonalCredentialsSection'
import { useToast } from '../components/Toast'
import { useShellActions, useShellUi } from '../shell/state'
import { useWindowIds } from '../shell/window-store'
import {
  resetAppearance,
  setAppearance,
  useAppearance,
  type WidgetDim,
  type WidgetStyle,
} from '../shell/widgetAppearance'
import { preferencesBackend } from '../lib/preferences'
import { cx } from '../components/ui'

export function SettingsApp() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, currentTheme)
  const appearance = useAppearance()
  const backend = preferencesBackend()
  const site = useSiteConfig()
  const [siteName, setSiteName] = useState(site.name)
  const [siteIcon, setSiteIcon] = useState(site.icon)
  const [siteSaving, setSiteSaving] = useState(false)
  const [iconUploading, setIconUploading] = useState(false)
  const iconFileRef = useRef<HTMLInputElement>(null)
  const siteEditedRef = useRef(false)
  const [operator, setOperator] = useState(getOperatorId)
  const toast = useToast()
  // 只订阅用得上的那几片：整份 useShell() 会在每次聚焦 / 拖拽时换引用，
  // 把这一整棵表单树带着重渲染（实测是多窗体场景下最贵的一处）
  const { editing, setEditing } = useShellUi()
  const { focusWin, closeWin } = useShellActions()
  const winIds = useWindowIds()
  const iconPath = siteIconPath(siteIcon)
  const siteDirty = siteName !== site.name || siteIcon !== site.icon

  // 全局配置异步 hydrate 或保存成功后同步草稿。site 在输入过程中保持同一引用，
  // 所以这里不会因每次按键触发，也不会覆盖尚未保存的编辑。
  useEffect(() => {
    if (siteEditedRef.current) return
    setSiteName(site.name)
    setSiteIcon(site.icon)
  }, [site.name, site.icon])

  const markSiteEdited = () => {
    siteEditedRef.current = true
  }

  const saveSite = async (
    values: { name: string; icon: string },
    successMessage: string,
    resetToDefault = false,
  ) => {
    if (siteSaving) return
    const name = values.name.trim()
    if (!name && !resetToDefault) {
      toast.error('站点标题不能为空；如需恢复默认，请点击“恢复默认站点”')
      return
    }
    if (name.length > 40) {
      toast.error('站点标题不能超过 40 个字符')
      return
    }
    setSiteSaving(true)
    try {
      const saved = await api.site.save({ name, icon: values.icon.trim() })
      siteEditedRef.current = false
      const effective = applyRemoteSiteConfig(saved)
      setSiteName(effective.name)
      setSiteIcon(effective.icon)
      toast.success(successMessage)
    } catch (error) {
      const message = error instanceof Error ? error.message : '保存站点配置失败'
      if (message) toast.error(message)
    } finally {
      setSiteSaving(false)
    }
  }

  const uploadIcon = async (file: File | undefined) => {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'].includes(file.type)) {
      toast.error('仅支持 PNG / JPG / GIF / WebP / SVG 图片')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('站点图标不能超过 5 MB')
      return
    }
    setIconUploading(true)
    try {
      const previewUrl = await uploadSiteIcon(file)
      siteEditedRef.current = true
      setSiteIcon(previewUrl)
      toast.success('图标已上传，点击“保存站点”后对所有用户生效')
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : '图标上传失败')
    } finally {
      setIconUploading(false)
      if (iconFileRef.current) iconFileRef.current.value = ''
    }
  }

  const commitOperator = (value: string) => {
    setOperator(value)
    const trimmed = value.trim()
    if (trimmed) setOperatorId(trimmed)
  }

  const resetLayout = () => {
    // 布局状态在 Desktop 里（组件级），用一个自定义事件通知它重置——
    // 为这一件事把整份布局提到全局 store 里不划算
    window.dispatchEvent(new CustomEvent('uiam-reset-desktop'))
    toast.success('已清除个人布局，回到角色/默认布局')
  }

  return (
    <div className="pane">
      <div className="pane-head">
        <div>
          <div className="pane-title">系统设置</div>
          <div className="pane-desc">站点身份、外观、操作者与桌面布局</div>
        </div>
      </div>

      <div className="sec-label">站点</div>
      <div className="field" style={{ maxWidth: 420 }}>
        <label className="label" htmlFor="site-name">
          站点标题
        </label>
        <input
          id="site-name"
          className="input"
          value={siteName}
          maxLength={40}
          disabled={siteSaving || iconUploading}
          onChange={(e) => {
            markSiteEdited()
            setSiteName(e.target.value)
          }}
          placeholder="显示在顶栏与浏览器标签上"
        />
        <label className="label" style={{ marginTop: 12 }}>
          站点图标
        </label>
        <div className="site-icons">
          {Object.entries(SITE_ICONS).map(([id, meta]) => (
            <button
              key={id}
              type="button"
              className={cx('site-icon-btn', siteIcon === id && 'on')}
              disabled={siteSaving || iconUploading}
              onClick={() => {
                markSiteEdited()
                setSiteIcon(id)
              }}
              title={meta.label}
              aria-label={`图标：${meta.label}`}
              aria-pressed={siteIcon === id}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d={meta.path} />
              </svg>
              <span>{meta.label}</span>
            </button>
          ))}
        </div>
        <input
          className="input"
          style={{ marginTop: 8 }}
          value={siteIconPath(siteIcon) ? '' : siteIcon}
          disabled={siteSaving || iconUploading}
          onChange={(e) => {
            markSiteEdited()
            setSiteIcon(e.target.value.trim())
          }}
          placeholder="或填图片 URL / 站点相对路径"
          aria-label="自定义站点图标地址"
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={iconUploading || siteSaving}
            onClick={() => iconFileRef.current?.click()}
          >
            {iconUploading ? '上传中…' : '上传图片'}
          </button>
          <input
            ref={iconFileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
            style={{ display: 'none' }}
            onChange={(e) => void uploadIcon(e.target.files?.[0])}
          />
          {!iconPath && siteIcon && (
            <img
              src={siteIconSrc(siteIcon, siteIcon !== site.icon, OSS_API_BASE)}
              alt="待保存图标预览"
              style={{ width: 28, height: 28, objectFit: 'contain', borderRadius: 6 }}
            />
          )}
        </div>
        <p className="hint" style={{ marginTop: 4 }}>
          配置保存在 <span className="mono">uiam_option</span>，对登录页和所有用户生效；未配置时
          回退到 <span className="mono">VITE_SITE_NAME</span> /{' '}
          <span className="mono">VITE_SITE_ICON</span> 或内置默认值。上传的图片保存在 OSS 的
          <span className="mono"> img </span>桶，保存后同步浏览器标签标题与 favicon。
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={siteSaving || iconUploading || !siteDirty}
            onClick={() => void saveSite({ name: siteName, icon: siteIcon }, '站点配置已保存')}
          >
            {siteSaving ? '保存中…' : '保存站点'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={siteSaving || iconUploading}
            onClick={() => void saveSite({ name: '', icon: '' }, '站点身份已恢复默认', true)}
          >
            恢复默认站点
          </button>
        </div>
      </div>

      <div className="sec-label">外观</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div className="seg" style={{ marginBottom: 0 }}>
          <button
            className={cx('seg-item', theme === 'light' && 'on')}
            onClick={(e) => {
              if (theme !== 'light') toggleTheme(e.currentTarget)
            }}
          >
            浅色
          </button>
          <button
            className={cx('seg-item', theme === 'dark' && 'on')}
            onClick={(e) => {
              if (theme !== 'dark') toggleTheme(e.currentTarget)
            }}
          >
            深色
          </button>
        </div>
        <span className="hint" style={{ margin: 0 }}>
          只有两态，点菜单栏的外观图标也是直接切，没有「跟随系统」第三档。
        </span>
      </div>

      <div className="sec-label">桌面组件外观</div>
      <div className="appearance-grid">
        <div className="field">
          <label className="label">图标与小组件样式</label>
          <div className="seg" style={{ marginBottom: 0 }}>
            {(
              [
                ['default', '默认'],
                ['clear', '透明'],
                ['tinted', '色调'],
              ] as [WidgetStyle, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                className={cx('seg-item', appearance.style === value && 'on')}
                onClick={() => setAppearance({ style: value })}
                aria-pressed={appearance.style === value}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="hint" style={{ marginTop: 4 }}>
            透明 / 色调会去掉彩色底纹，内容按 primary、accent 两组统一染白或染色。
          </p>
        </div>
        <div className="field">
          <label className="label">调暗桌面小组件</label>
          <div className="seg" style={{ marginBottom: 0 }}>
            {(
              [
                ['auto', '自动'],
                ['always', '始终'],
                ['never', '永不'],
              ] as [WidgetDim, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                className={cx('seg-item', appearance.dim === value && 'on')}
                onClick={() => setAppearance({ dim: value })}
                aria-pressed={appearance.dim === value}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="hint" style={{ marginTop: 4 }}>
            自动：有窗口盖住桌面时转单色，让组件退到背景里。
          </p>
        </div>
      </div>

      <div className="field" style={{ maxWidth: 420, marginTop: 10 }}>
        {/* 方向与 macOS「外观 → Liquid Glass」一致：左 Clear、右 Tinted。
            滑块 value 就是 1 - glass，所以读数必须显示「不透明度」才和滑块位置同向 */}
        <label className="label" htmlFor="glass-range">
          Liquid Glass · 不透明度 {Math.round((1 - appearance.glass) * 100)}%
        </label>
        <input
          id="glass-range"
          className="range"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={1 - appearance.glass}
          onChange={(e) => setAppearance({ glass: 1 - Number(e.target.value) })}
          aria-label="Liquid Glass 不透明度"
          aria-valuetext={`${Math.round((1 - appearance.glass) * 100)}% 不透明`}
        />
        <div className="range-ends">
          <span>更清晰（透明）</span>
          <span>更不透明（着色）</span>
        </div>
        <p className="hint" style={{ marginTop: 4 }}>
          一个值全局统一：Dock、菜单栏、窗口装饰、桌面组件共用同一档；材质是静态合成，
          不启用 <span className="mono">backdrop-filter</span>。
        </p>
      </div>

      {appearance.style === 'tinted' && (
        <div className="field" style={{ maxWidth: 220, marginTop: 8 }}>
          <label className="label" htmlFor="wg-tint">
            色调
          </label>
          <input
            id="wg-tint"
            className="input"
            type="color"
            value={appearance.tint}
            onChange={(e) => setAppearance({ tint: e.target.value })}
          />
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <button className="btn btn-sm" onClick={() => resetAppearance()}>
          恢复默认外观
        </button>
        <span className="hint" style={{ margin: 0 }}>
          偏好存于 {backend.label}
          {backend.kind === 'local' && '（偏好暂未接入，配置后可切换）'}。
        </span>
      </div>

      <div className="sec-label">操作者</div>
      <div className="field" style={{ maxWidth: 340 }}>
        <label className="label">操作者 ID</label>
        <input
          className="input"
          value={operator}
          inputMode="numeric"
          onChange={(e) => commitOperator(e.target.value)}
        />
        <p className="hint" style={{ marginTop: 4 }}>
          写接口必带 <span className="mono">X-User-Id</span>，服务端把它记进
          <span className="mono"> creater_id / updater_id</span>。一期没有登录，
          所以这里是人工填的数字。
        </p>
      </div>

      <div className="sec-label">桌面</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button className="btn btn-sm" onClick={() => setEditing(!editing)}>
          {editing ? '完成编辑' : '编辑桌面'}
        </button>
        <button className="btn btn-sm" onClick={resetLayout}>
          恢复服务端布局
        </button>
        <span className="hint" style={{ margin: 0 }}>
          直接拖动组件即可摆放，松手自动吸附网格；编辑态用于点右下手柄改尺寸、点左上「−」移除。
          自己摆过的桌面优先于角色与默认布局；「恢复服务端布局」会清除个人配置。
          偏好存于 {backend.label}。
        </span>
      </div>

      <DirectorySection />

      <PersonalCredentialsSection />

      <CustomAppsSection />

      <div className="sec-label">窗口</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {winIds.length === 0 && <span className="hint">当前没有打开的窗口</span>}
        {winIds.map((id) => (
          <button key={id} className="btn btn-sm" onClick={() => focusWin(id)}>
            聚焦 {APP_MAP[id]?.name ?? id}
          </button>
        ))}
        {winIds.length > 0 && (
          <button
            className="btn btn-sm"
            onClick={() => winIds.forEach((id) => closeWin(id))}
          >
            全部关闭
          </button>
        )}
      </div>
    </div>
  )
}
