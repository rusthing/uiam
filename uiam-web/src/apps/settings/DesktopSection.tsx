/**
 * 桌面分区：布局、组件外观（带实时预览）、小组件中心与个人快捷方式。
 *
 * 外观控件右侧放一张真组件做预览：这一区的三个滑块互相牵制（透明会让文字转白、
 * 色调又盖一层），只给数值用户判断不出「最后长什么样」。
 */
import { useEffect, useState } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useToast } from '../../components/Toast'
import { cx } from '../../components/ui'
import { preferencesBackend } from '../../lib/preferences'
import { useShellActions, useShellUi } from '../../shell/state'
import {
  resetAppearance,
  setAppearance,
  useAppearance,
  type WidgetDim,
  type WidgetStyle,
} from '../../shell/widgetAppearance'
import { CustomAppsSection } from '../CustomAppsSection'

function AppearancePreview() {
  return (
    <div className="wg-preview" aria-hidden="true">
      <div className="widget wg-preview-tile">
        <span className="wg-preview-kicker">现在</span>
        <span className="wg-preview-value">21°</span>
        <span className="wg-preview-desc">多云转晴</span>
      </div>
      <div className="widget wg-preview-tile">
        <span className="wg-preview-kicker">待办</span>
        <span className="wg-preview-value">3</span>
        <span className="wg-preview-desc">今天到期</span>
      </div>
      <div className="widget wg-preview-tile wg-preview-wide">
        <span className="wg-preview-kicker">网关</span>
        <span className="wg-preview-desc">2 个实例健康 · 1 条待发布路由</span>
      </div>
    </div>
  )
}

export function DesktopSection({ windowId }: { windowId?: string }) {
  const appearance = useAppearance()
  const backend = preferencesBackend()
  const toast = useToast()
  const { editing, setEditing } = useShellUi()
  const { minimizeWin } = useShellActions()
  const [confirmReset, setConfirmReset] = useState(false)

  const resetLayout = () => {
    setConfirmReset(false)
    // 布局状态在 Desktop 组件里，用一个自定义事件通知它重置；
    // 为这一件事把整份布局提到全局 store 里不划算
    window.dispatchEvent(new CustomEvent('uiam-reset-desktop'))
    toast.success('已清除个人布局，回到角色/默认布局')
  }

  const openGallery = () => {
    window.dispatchEvent(new CustomEvent('uiam-open-gallery'))
  }

  // 桌面组件库在窗口下面：真正打开后再把设置窗收进 Dock，否则用户只看到
  // 自己的窗口盖住了刚叫出来的东西。失败（例如角色布局只读）时不收窗。
  useEffect(() => {
    if (!windowId) return
    const onOpened = () => {
      toast.info('已进入桌面编辑：挑好组件后点桌面右下「完成」返回')
      minimizeWin(windowId)
    }
    window.addEventListener('uiam-gallery-opened', onOpened)
    return () => window.removeEventListener('uiam-gallery-opened', onOpened)
  }, [minimizeWin, toast, windowId])

  return (
    <>
      <section className="settings-block" data-setting="desktop.layout">
        <div className="settings-block-head">
          <h3>桌面布局</h3>
          <p>
            直接拖动组件即可摆放，松手吸附网格；编辑态下用右下手柄改尺寸、左上「−」移除。
            自己摆过的桌面优先于角色与默认布局，偏好存于 {backend.label}。
          </p>
        </div>
        <div className="settings-row">
          <button type="button" className="btn btn-sm" onClick={() => setEditing(!editing)}>
            {editing ? '完成编辑' : '编辑桌面'}
          </button>
          <button type="button" className="btn btn-sm" onClick={openGallery}>
            小组件中心
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-setting="desktop.reset-layout"
            onClick={() => setConfirmReset(true)}
          >
            恢复默认布局
          </button>
        </div>
        <p className="hint" style={{ marginBottom: 0 }}>
          「恢复默认布局」只清除你自己的摆放与尺寸，不会动角色下发的组件清单。
        </p>
      </section>

      <section className="settings-block" data-setting="desktop.appearance">
        <div className="settings-block-head">
          <h3>组件外观</h3>
          <p>一个 Liquid Glass 值全局统一：Dock、菜单栏、窗口装饰与桌面组件共用同一档。</p>
        </div>
        <div className="settings-appearance">
          <div className="settings-appearance-controls">
            <div className="field">
              <span className="label">图标与小组件样式</span>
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
                    type="button"
                    className={cx('seg-item', appearance.style === value && 'on')}
                    aria-pressed={appearance.style === value}
                    onClick={() => setAppearance({ style: value })}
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
              <span className="label">调暗桌面小组件</span>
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
                    type="button"
                    className={cx('seg-item', appearance.dim === value && 'on')}
                    aria-pressed={appearance.dim === value}
                    onClick={() => setAppearance({ dim: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="hint" style={{ marginTop: 4 }}>
                自动：有窗口盖住桌面时转单色，让组件退到背景里。
              </p>
            </div>

            <div className="field">
              {/* 方向与 macOS「外观 → Liquid Glass」一致：左 Clear、右 Tinted。
                  滑块 value 是 1 - glass，所以读数必须显示「不透明度」才和滑块位置同向 */}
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
                onChange={(event) => setAppearance({ glass: 1 - Number(event.target.value) })}
                aria-valuetext={`${Math.round((1 - appearance.glass) * 100)}% 不透明`}
              />
              <div className="range-ends">
                <span>更清晰（透明）</span>
                <span>更不透明（着色）</span>
              </div>
              <p className="hint" style={{ marginTop: 4 }}>
                材质是静态合成，不启用 <span className="mono">backdrop-filter</span>。
              </p>
            </div>

            {appearance.style === 'tinted' && (
              <div className="field" style={{ maxWidth: 200 }}>
                <label className="label" htmlFor="wg-tint">
                  色调
                </label>
                <input
                  id="wg-tint"
                  className="input"
                  type="color"
                  value={appearance.tint}
                  onChange={(event) => setAppearance({ tint: event.target.value })}
                />
              </div>
            )}

            <div className="settings-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  resetAppearance()
                  toast.success('已恢复默认外观')
                }}
              >
                恢复默认外观
              </button>
              <span className="hint" style={{ margin: 0 }}>
                偏好存于 {backend.label}
                {backend.kind === 'local' && '（偏好暂未接入远端，配置后可按账号同步）'}。
              </span>
            </div>
          </div>

          <div className="settings-appearance-preview">
            <div className="settings-preview-label">实时预览</div>
            <AppearancePreview />
            <p className="hint" style={{ marginBottom: 0 }}>
              预览用的是真实组件材质；桌面上的效果与这里一致。
            </p>
          </div>
        </div>
      </section>

      <div data-setting="desktop.shortcuts">
        <CustomAppsSection />
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="恢复默认布局？"
        description="会清除你自己的组件摆放与尺寸，回到角色/默认布局。个人快捷方式与组件外观不受影响。此操作不可撤销。"
        confirmText="恢复默认布局"
        danger
        onCancel={() => setConfirmReset(false)}
        onConfirm={resetLayout}
      />
    </>
  )
}
