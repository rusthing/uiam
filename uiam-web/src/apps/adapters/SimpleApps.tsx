/**
 * 非文档型模式的占位适配器。
 *
 * external 由 Shell 的 openApp 直接开新标签页，正常不会渲染到这里；这里只是兜底，
 * 保证即使用了历史 deep-link 误开窗口，用户也能看到明确出口而不是空白页。
 *
 * federation / sandbox / webcomponent 是后续阶段要接的模式，先把入口占住：清单里
 * 能登记、启动台能搜到，点了会说明「待接入」，而不是伪装成可用的空壳。
 */
import type { AppMeta } from '../meta'

export function ExternalApp({ app }: { app: AppMeta }) {
  const url = app.url ?? '/'
  return (
    <div className="pane">
      <div className="pane-title">{app.name}</div>
      <div className="pane-desc">这个应用按独立页面运行，点击下面链接在新标签页打开。</div>
      <div style={{ marginTop: 14 }}>
        <a className="btn btn-primary" href={url} target="_blank" rel="noreferrer">
          在新标签页打开
        </a>
      </div>
    </div>
  )
}

export function PendingApp({ app }: { app: AppMeta }) {
  // pending 是「adm 里定义了、但这一端还没有落地方式」：既不是编译期注册的内置
  // 应用（没有渲染器），也没填入口地址。历史遗留的 sandbox / webcomponent 等
  // 未接入模式也会落到这里，所以文案分两句写。
  return (
    <div className="pane">
      <div className="pane-title">{app.name}</div>
      <div className="pane-desc">
        {app.mode === 'pending' ? (
          <>
            adm 里已经登记了这个应用，但还没有可打开的方式：这一端没有前端渲染器，
            也没有入口地址。让管理员在 adm「应用管理」里给它填一个入口地址
            （以 / 开头的站内路径，或完整的 http(s) 地址），或者由前端补一个渲染器。
          </>
        ) : (
          <>该应用登记为「{app.mode}」模式，适配器尚未接入。当前请从启动台选择其它应用。</>
        )}
      </div>
    </div>
  )
}
