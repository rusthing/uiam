import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './App'
import { initTheme } from './lib/theme'
import { initEffects } from './lib/effects'
import { attachStorageSync, initPreferences } from './lib/preferences'
import { initWidgetCatalog } from './lib/widgetCatalog'
import { initSite } from './lib/site'
import { syncOperatorFromSession } from './lib/session'
import { readSession } from './lib/auth-core'
import { initAppearance } from './shell/widgetAppearance'
// 副作用导入：把偏好里的个人快捷方式在首次渲染前并进应用注册表，
// 否则 Dock 的固定项、窗口几何这些启动时就读表的逻辑会先按「内置应用」筛一遍。
import './apps/custom-apps'
import { loadDirectory } from './apps/directory'

// 主题的初值已经由 index.html 里的内联脚本写进 <html data-theme>，
// 这里只是把模块内状态对齐过去，避免首次切换时判断错方向。
initTheme()
// 流畅模式同理：档位写成 <html data-fx>，必须在任何元素挂载前落地，
// 否则首次打开会先演一遍入场动画再跳成无动画
initEffects()
// 站点标题/图标先按构建默认值落地，再异步以 uiam_option 中的全局配置覆盖。
initSite()
// 统一登录态存在时，把 userId 回填给 uiam 的 X-User-Id；没登录则保留原降级行为
syncOperatorFromSession()
initAppearance()
attachStorageSync()
void initPreferences()
// widget 定义与生效布局（用户 > 角色 > 默认）：失败时前端保留内置兜底
void initWidgetCatalog()
// 已存在会话时预拉应用目录；未登录的首次 401 不改动注册表，登录成功后由
// DesktopShell 按当前 userId 再拉一次。这里不阻塞登录门的首屏渲染。
if (readSession()) void loadDirectory()

const container = document.getElementById('root')
if (!container) throw new Error('#root 不存在')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
