/**
 * 站点分区：全局站点身份（标题 + 图标），带三处真实位置的预览。
 *
 * 这一区是设置里唯一「改了自己、别人也变」的地方，所以：
 *   · 标题与图标都做成草稿，点保存才生效，切换/关窗有未保存拦截；
 *   · 预览按真实渲染位置摆（浏览器标签、菜单栏、登录页），不只给一个图标方块；
 *   · 没有 `PUT:/uiam/site` 权限时整区只读，并说明去找谁开权限；
 *   · 恢复默认是破坏性动作，二次确认。
 */
import { useEffect, useRef, useState } from 'react'
import { ApiError, OSS_API_BASE, api, uploadSiteIcon } from '../../lib/api'
import {
  SITE_ICONS,
  applyRemoteSiteConfig,
  siteIconPath,
  siteIconSrc,
  useSiteConfig,
} from '../../lib/site'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useToast } from '../../components/Toast'
import { cx } from '../../components/ui'
import {
  SITE_TITLE_MAX,
  siteDraftChanged,
  validateSiteIcon,
  validateSiteTitle,
  type SiteCapability,
} from './model'

const PRESET_IDS = Object.keys(SITE_ICONS)

function IconGlyph({ icon, draft, size = 20 }: { icon: string; draft?: boolean; size?: number }) {
  const path = siteIconPath(icon)
  if (path) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d={path} />
      </svg>
    )
  }
  if (!icon) return null
  return (
    <img
      src={siteIconSrc(icon, draft, OSS_API_BASE)}
      alt=""
      width={size}
      height={size}
      style={{ objectFit: 'contain', borderRadius: 5 }}
    />
  )
}

/** 403 在站点区几乎只有一种原因：没有「站点 → 修改」权限，别把原始报文甩给用户 */
function describeSaveError(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) {
    return '没有修改站点配置的权限（需要「系统设置 → 站点 → 修改」）'
  }
  if (error instanceof Error && error.message) return error.message
  return '保存站点配置失败'
}

export function SiteSection({
  capability,
  discardTick,
  onDirtyChange,
}: {
  capability: SiteCapability
  discardTick: number
  onDirtyChange: (dirty: boolean) => void
}) {
  const site = useSiteConfig()
  const toast = useToast()
  const [name, setName] = useState(site.name)
  const [icon, setIcon] = useState(site.icon)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const editedRef = useRef(false)

  const readonly = capability.known && !capability.canModify
  const dirty = siteDraftChanged(site, { name, icon })
  const busy = saving || uploading
  const iconPreviewDraft = icon !== site.icon

  // 全局配置 hydrate 或保存成功后同步草稿；编辑中不覆盖用户输入
  useEffect(() => {
    if (editedRef.current) return
    setName(site.name)
    setIcon(site.icon)
  }, [site.name, site.icon])

  // 上层确认「丢弃草稿」后回到已保存值。用 ref 记已处理的 tick：
  // 依赖里带上 site.* 之后，tick 不变时的全局刷新不该再把草稿清掉。
  const handledDiscard = useRef(0)
  useEffect(() => {
    if (discardTick === handledDiscard.current) return
    handledDiscard.current = discardTick
    editedRef.current = false
    setName(site.name)
    setIcon(site.icon)
    setError('')
  }, [discardTick, site.name, site.icon])

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])

  const edit = (patch: { name?: string; icon?: string }) => {
    if (readonly) return
    editedRef.current = true
    if (patch.name !== undefined) setName(patch.name)
    if (patch.icon !== undefined) setIcon(patch.icon)
    setError('')
  }

  const save = async (values: { name: string; icon: string }, message: string, reset = false) => {
    if (busy || readonly) return
    if (!reset) {
      const titleError = validateSiteTitle(values.name)
      if (titleError) {
        setError(titleError)
        return
      }
      const iconError = validateSiteIcon(values.icon, PRESET_IDS)
      if (iconError) {
        setError(iconError)
        return
      }
    }
    setSaving(true)
    setError('')
    try {
      const saved = await api.site.save({ name: values.name.trim(), icon: values.icon.trim() })
      editedRef.current = false
      const effective = applyRemoteSiteConfig(saved)
      setName(effective.name)
      setIcon(effective.icon)
      toast.success(message)
    } catch (saveError) {
      const messageText = describeSaveError(saveError)
      setError(messageText)
      toast.error(messageText)
    } finally {
      setSaving(false)
    }
  }

  const upload = async (file: File | undefined) => {
    if (!file) return
    if (readonly) return
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'].includes(file.type)) {
      setError('仅支持 PNG / JPG / GIF / WebP / SVG 图片')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('站点图标不能超过 5 MB')
      return
    }
    setUploading(true)
    setError('')
    try {
      const previewUrl = await uploadSiteIcon(file)
      edit({ icon: previewUrl })
      toast.success('图标已上传，点击「保存站点」后对所有用户生效')
    } catch (uploadError) {
      const message = uploadError instanceof Error && uploadError.message ? uploadError.message : '图标上传失败'
      setError(message)
      toast.error(message)
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const reset = async () => {
    setConfirmReset(false)
    await save({ name: '', icon: '' }, '站点身份已恢复默认', true)
  }

  return (
    <>
      {readonly && (
        <div className="settings-banner" role="status">
          当前账号没有「站点 → 修改」权限，这一区只读。需要修改请联系管理员在角色里补上该权限。
        </div>
      )}

      <div className="settings-site">
        <div className="settings-site-form">
          <section className="settings-block" data-setting="site.title">
            <div className="settings-block-head">
              <h3>
                站点标题
                <span className="settings-scope">全局</span>
              </h3>
              <p>显示在浏览器标签、菜单栏与登录页。保存后对所有用户与未登录页面同时生效。</p>
            </div>
            <div className="field" style={{ maxWidth: 460 }}>
              <div className="settings-input-row">
                <input
                  id="site-name"
                  className="input"
                  value={name}
                  maxLength={SITE_TITLE_MAX}
                  disabled={busy || readonly}
                  placeholder="例如：统一身份认证平台"
                  aria-describedby="site-name-count"
                  onChange={(event) => edit({ name: event.target.value })}
                />
                <span id="site-name-count" className="settings-count">
                  {Array.from(name.trim()).length}/{SITE_TITLE_MAX}
                </span>
              </div>
            </div>
          </section>

          <section className="settings-block" data-setting="site.icon">
            <div className="settings-block-head">
              <h3>
                站点图标
                <span className="settings-scope">全局</span>
              </h3>
              <p>预设、上传或填写图片地址。上传的图片进 OSS 的 img 桶，保存后才被引用。</p>
            </div>

            <div className="site-icons">
              {Object.entries(SITE_ICONS).map(([id, meta]) => (
                <button
                  key={id}
                  type="button"
                  className={cx('site-icon-btn', icon === id && 'on')}
                  disabled={busy || readonly}
                  onClick={() => edit({ icon: id })}
                  title={meta.label}
                  aria-label={`图标：${meta.label}`}
                  aria-pressed={icon === id}
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d={meta.path} />
                  </svg>
                  <span>{meta.label}</span>
                </button>
              ))}
            </div>

            <div className="field" style={{ maxWidth: 460, marginTop: 10 }}>
              <span className="label">图片地址 / 站内路径</span>
              <div className="settings-input-row">
                <input
                  className="input"
                  value={siteIconPath(icon) ? '' : icon}
                  disabled={busy || readonly}
                  placeholder="https://… 或 /static/icon.png"
                  aria-label="自定义站点图标地址"
                  onChange={(event) => edit({ icon: event.target.value.trim() })}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || readonly}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploading ? '上传中…' : '上传图片'}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
                  style={{ display: 'none' }}
                  onChange={(event) => void upload(event.target.files?.[0])}
                />
              </div>
            </div>

            <p className="hint" style={{ marginTop: 8 }}>
              支持的协议只有 http(s) 与站内相对路径；<span className="mono">javascript:</span>、
              <span className="mono">data:</span> 一律拒绝。上传但未保存的图片不会生效。
            </p>
          </section>
        </div>

        <aside className="settings-site-preview">
          <div className="settings-preview-label">预览 · 跟随草稿</div>
          <div className="site-preview-stack">
            <div className="site-preview-card">
              <div className="settings-preview-label">浏览器标签</div>
              <div className="site-preview-tab">
                <span className="site-preview-favicon">
                  <IconGlyph icon={icon} draft={iconPreviewDraft} size={14} />
                </span>
                <span className="site-preview-tab-title">{name.trim() || '未命名站点'}</span>
                <span className="site-preview-tab-x">×</span>
              </div>
              <div className="site-preview-urlbar">uiam.example.com</div>
            </div>

            <div className="site-preview-card">
              <div className="settings-preview-label">菜单栏</div>
              <div className="site-preview-menubar">
                <span className="site-preview-brand">
                  <span className="site-preview-brand-icon">
                    <IconGlyph icon={icon} draft={iconPreviewDraft} size={15} />
                  </span>
                  <span>{name.trim() || '未命名站点'}</span>
                </span>
                <span className="site-preview-menubar-tail" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            </div>

            <div className="site-preview-card">
              <div className="settings-preview-label">登录页</div>
              <div className="site-preview-login">
                <span className="site-preview-login-icon">
                  <IconGlyph icon={icon} draft={iconPreviewDraft} size={22} />
                </span>
                <b>{name.trim() || '未命名站点'}</b>
                <span className="site-preview-login-sub">登录后进入工作台</span>
                <span className="site-preview-login-field" aria-hidden="true" />
                <span className="site-preview-login-field" aria-hidden="true" />
                <span className="site-preview-login-btn" aria-hidden="true">
                  登录
                </span>
              </div>
            </div>
          </div>
          <p className="hint">
            标题过长会在菜单栏与标签里截断，建议 12 个汉字以内；图标在 14–26px 下都要能认出来。
          </p>
        </aside>
      </div>

      <div className="settings-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || readonly || !dirty}
          onClick={() => void save({ name, icon }, '站点配置已保存')}
        >
          {saving ? '保存中…' : '保存站点'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || !dirty}
          onClick={() => {
            editedRef.current = false
            setName(site.name)
            setIcon(site.icon)
            setError('')
          }}
        >
          撤销修改
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || readonly}
          onClick={() => setConfirmReset(true)}
        >
          恢复默认站点
        </button>
        <span className="settings-dirty" data-dirty={dirty ? 'true' : 'false'}>
          {dirty ? '有未保存的修改' : '已与线上一致'}
        </span>
      </div>

      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}

      <p className="hint">
        配置存在 <span className="mono">uiam_option</span> 的 <span className="mono">site_title</span> /{' '}
        <span className="mono">site_icon</span>；未配置时回退到 <span className="mono">VITE_SITE_NAME</span> /{' '}
        <span className="mono">VITE_SITE_ICON</span> 或内置默认值。保存后同步浏览器标签标题与 favicon。
      </p>

      <ConfirmDialog
        open={confirmReset}
        title="恢复默认站点身份？"
        description="会把站点标题与图标清空，回退到部署时配置的默认值（VITE_SITE_NAME / VITE_SITE_ICON）或内置默认，对所有用户生效。"
        confirmText="恢复默认"
        danger
        busy={saving}
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => void reset()}
      />
    </>
  )
}
