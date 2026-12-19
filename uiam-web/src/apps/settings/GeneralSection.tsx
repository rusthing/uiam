/**
 * 通用分区：外观、动效与偏好存哪里。这一区全部只影响本机/本账号。
 */
import { useSyncExternalStore } from 'react'
import { currentEffects, setEffects, subscribeEffects, type EffectLevel } from '../../lib/effects'
import { preferencesBackend } from '../../lib/preferences'
import { currentTheme, subscribeTheme, toggleTheme } from '../../lib/theme'
import { cx } from '../../components/ui'

export function GeneralSection() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, currentTheme)
  const effects = useSyncExternalStore(subscribeEffects, currentEffects, currentEffects)
  const backend = preferencesBackend()

  return (
    <>
      <section className="settings-block" data-setting="general.theme">
        <div className="settings-block-head">
          <h3>外观</h3>
          <p>主题跟着本机走，不随账号同步；菜单栏右上角的外观按钮等效。</p>
        </div>
        <div className="settings-row">
          <div className="seg" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={cx('seg-item', theme === 'light' && 'on')}
              aria-pressed={theme === 'light'}
              onClick={(event) => {
                if (theme !== 'light') toggleTheme(event.currentTarget)
              }}
            >
              浅色
            </button>
            <button
              type="button"
              className={cx('seg-item', theme === 'dark' && 'on')}
              aria-pressed={theme === 'dark'}
              onClick={(event) => {
                if (theme !== 'dark') toggleTheme(event.currentTarget)
              }}
            >
              深色
            </button>
          </div>
          <span className="hint" style={{ margin: 0 }}>
            只有浅色与深色两态，没有「跟随系统」第三档。
          </span>
        </div>
      </section>

      <section className="settings-block" data-setting="general.effects">
        <div className="settings-block-head">
          <h3>流畅模式</h3>
          <p>
            只关掉「按帧付账」的大面积效果（壁纸位移、大面积阴影过渡等），淡入淡出和 hover
            过渡保留，不会看起来像坏了。
          </p>
        </div>
        <div className="settings-row">
          <div className="seg" style={{ marginBottom: 0 }}>
            {(
              [
                ['full', '完整效果'],
                ['lite', '流畅模式'],
              ] as [EffectLevel, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={cx('seg-item', effects === value && 'on')}
                aria-pressed={effects === value}
                onClick={() => setEffects(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="hint" style={{ margin: 0 }}>
            这是「这台机器显卡行不行」的开关，只存本机，换设备不会跟过去。
          </span>
        </div>
      </section>

      <section className="settings-block" data-setting="general.storage">
        <div className="settings-block-head">
          <h3>偏好存储位置</h3>
          <p>桌面布局、组件外观、个人快捷方式与打开次数都写在这里。</p>
        </div>
        <div className="settings-info">
          <div className="settings-info-row">
            <span>当前后端</span>
            <b>{backend.kind === 'remote' ? '配置中心' : '本机 localStorage'}</b>
          </div>
          {backend.kind === 'remote' && (
            <div className="settings-info-row">
              <span>接口地址</span>
              <b className="mono">{backend.label}</b>
            </div>
          )}
          <div className="settings-info-row">
            <span>同步内容</span>
            <b>桌面布局、组件外观、快捷方式、打开次数</b>
          </div>
          <div className="settings-info-row">
            <span>外观与动效</span>
            <b>仅本机（localStorage）</b>
          </div>
        </div>
        <p className="hint" style={{ marginBottom: 0 }}>
          想核对具体存了哪些 key，到「诊断 → 偏好存储」看明细；远端不可达时读写自动退回本机，
          切换地址需要部署侧配置 <span className="mono">VITE_PREFERENCES_URL</span>。
        </p>
      </section>
    </>
  )
}
