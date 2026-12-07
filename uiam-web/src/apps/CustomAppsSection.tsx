/**
 * 设置页的「自定义应用」：列表 + 行内表单 + 删除确认。
 *
 * 只做「地址 + 打开方式」这一层，不碰构建：新增的应用进偏好 `uiam-apps`，刷新后
 * 仍在；要真正的联邦控制台（共享 React 单例）还是得改 `meta.ts` 和 `vite.config`。
 * 表单校验规则全在 `custom-apps.ts`，这里只负责把错误原样显示出来。
 */
import { useState } from 'react'
import { AppTile } from './AppTile'
import {
  MAX_CUSTOM_APPS,
  removeCustomApp,
  saveCustomApp,
  toDraft,
  useCustomApps,
  type CustomAppDraft,
  type CustomMode,
} from './custom-apps'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { useToast } from '../components/Toast'
import { cx } from '../components/ui'
import { useShellActions, useShellUi } from '../shell/state'
import { useWindowIds } from '../shell/window-store'

const EMPTY: CustomAppDraft = {
  name: '',
  desc: '',
  mode: 'iframe',
  url: '',
  route: '',
  icon: '',
}

export function CustomAppsSection() {
  const apps = useCustomApps()
  const { pinned, togglePin } = useShellUi()
  const { openApp, closeWin } = useShellActions()
  const winIds = useWindowIds()
  const toast = useToast()
  const [draft, setDraft] = useState<CustomAppDraft | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<string | null>(null)

  const patch = (part: Partial<CustomAppDraft>) =>
    setDraft((prev) => (prev ? { ...prev, ...part } : prev))

  const startAdd = () => {
    setDraft({ ...EMPTY })
    setError('')
  }

  const submit = () => {
    if (!draft) return
    const result = saveCustomApp(draft)
    if (!result.ok) {
      setError(result.error)
      return
    }
    const { app } = result
    // 编辑正在开着的应用：地址 / 模式变了也不会热更新窗口，直接收掉让用户重开
    if (draft.id && winIds.includes(app.id)) closeWin(app.id)
    // 新增就顺手固定到 Dock，否则要去启动台里翻
    if (!draft.id && !pinned.includes(app.id)) togglePin(app.id)
    toast.success(draft.id ? `「${app.name}」已更新` : `「${app.name}」已添加`)
    setDraft(null)
    setError('')
  }

  const confirmDelete = () => {
    if (!pending) return
    closeWin(pending)
    removeCustomApp(pending)
    toast.success('已删除快捷方式')
    setPending(null)
    if (draft?.id === pending) setDraft(null)
  }

  return (
    <>
      <div className="sec-label">个人快捷方式</div>
      <p className="hint" style={{ marginTop: 0, marginBottom: 8 }}>
        只是「你自己的」桌面入口，不是应用定义：应用清单由 adm 的「应用管理」统一下发（含端类型、图标、入口地址），
        这里最多再挂 {MAX_CUSTOM_APPS} 个地址，跟着偏好按账号同步。
        只支持「窗口内 iframe」和「新标签页」两种打开方式；要共享 React 单例的联邦应用、或者要给别人也看见，
        请到 adm「应用管理」里加应用。
      </p>

      {apps.length === 0 && !draft && (
        <p className="hint" style={{ margin: '0 0 8px' }}>
          还没有个人快捷方式。
        </p>
      )}

      {apps.length > 0 && (
        <div className="ca-list">
          {apps.map((app) => (
            <div className="ca-row" key={app.id}>
              <AppTile id={app.id} className="ca-tile" />
              <div className="ca-meta">
                <div className="ca-name">{app.name}</div>
                <div className="ca-sub" title={app.url}>
                  {app.mode === 'external' ? '新标签页' : '窗口内'} · {app.url}
                </div>
              </div>
              <div className="ca-ops">
                <button className="btn btn-sm" onClick={() => openApp(app.id)}>
                  打开
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setDraft(toDraft(app))
                    setError('')
                  }}
                >
                  编辑
                </button>
                <button className="btn btn-sm btn-danger" onClick={() => setPending(app.id)}>
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {!draft && (
        <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={startAdd}>
          添加应用
        </button>
      )}

      {draft && (
        <div className="ca-form">
          <div className="ca-grid">
            <div className="field">
              <label className="label" htmlFor="ca-name">
                名称
              </label>
              <input
                id="ca-name"
                className="input"
                maxLength={24}
                value={draft.name}
                onChange={(e) => patch({ name: e.target.value })}
                placeholder="例如：运维面板"
              />
            </div>
            <div className="field">
              <label className="label">打开方式</label>
              <div className="seg" style={{ marginBottom: 0 }}>
                {(
                  [
                    ['iframe', '窗口内'],
                    ['external', '新标签页'],
                  ] as [CustomMode, string][]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    className={cx('seg-item', draft.mode === mode && 'on')}
                    onClick={() => patch({ mode, route: mode === 'external' ? '' : draft.route })}
                    aria-pressed={draft.mode === mode}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="ca-url">
              地址
            </label>
            <input
              id="ca-url"
              className="input"
              value={draft.url}
              onChange={(e) => patch({ url: e.target.value })}
              placeholder={
                draft.mode === 'external' ? 'https://example.com/console' : '/console/ 或 https://…'
              }
              spellCheck={false}
            />
          </div>

          <div className="ca-grid">
            <div className="field">
              <label className="label" htmlFor="ca-desc">
                说明（可选）
              </label>
              <input
                id="ca-desc"
                className="input"
                maxLength={60}
                value={draft.desc}
                onChange={(e) => patch({ desc: e.target.value })}
                placeholder="启动台搜索也会匹配这段文字"
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="ca-route">
                初始路由（可选）
              </label>
              <input
                id="ca-route"
                className="input"
                value={draft.route}
                onChange={(e) => patch({ route: e.target.value })}
                placeholder="/dashboard"
                disabled={draft.mode === 'external'}
                spellCheck={false}
              />
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="ca-icon">
              图标地址（可选）
            </label>
            <input
              id="ca-icon"
              className="input"
              value={draft.icon}
              onChange={(e) => patch({ icon: e.target.value })}
              placeholder="https://…/icon.png 或 /icons/ops.svg；不填用名称首字"
              spellCheck={false}
            />
          </div>

          {error && <p className="ca-error">{error}</p>}

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-sm" onClick={submit}>
              {draft.id ? '保存修改' : '添加'}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => {
                setDraft(null)
                setError('')
              }}
            >
              取消
            </button>
            <span className="hint" style={{ margin: 0 }}>
              地址只接受 http(s) 或 / 开头的站内路径。
            </span>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pending !== null}
        title="删除快捷方式？"
        description="只从当前账号的桌面入口里移除，不影响被打开的系统，也不影响 adm 里的应用定义。Dock 上的图标需要再点一次「移除」。"
        confirmText="删除"
        danger
        onCancel={() => setPending(null)}
        onConfirm={confirmDelete}
      />
    </>
  )
}
