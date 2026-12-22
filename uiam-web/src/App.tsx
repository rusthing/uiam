/**
 * 应用入口：一个桌面，没有路由。
 *
 * Provider 的顺序是有讲究的：
 * `Toast`（任何一层都可能弹提示）→ `GatewayList`（数据底座）→ `Overview`（桌面组件用的
 * 聚合数据）→ `Shell`（窗口与 Dock 状态）→ 桌面本体。反过来会让某个组件在挂载时
 * 拿不到 context 而抛错，且报错位置离真正的原因很远。
 */
import { useEffect } from 'react'
import { ToastProvider } from './components/Toast'
import { ConfirmProvider } from './components/ui/overlay'
import { AuthProvider, useAuth } from './lib/auth-context'
import { loadDirectory } from './apps/directory'
import { SessionLockWatcher } from './lib/session-watch'
import { verifyAndLock } from './lib/session-lock'
import { installSessionExpiredBridge } from './lib/session-expired-bridge'
import { GatewayListProvider } from './state/GatewayList'
import { OverviewProvider } from './shell/overview'
import { ShellProvider } from './shell/state'
import { Desktop } from './shell/Desktop'
import { Dock } from './shell/Dock'
import { Launchpad } from './shell/Launchpad'
import { MenuBar } from './shell/MenuBar'
import { LoginScreen } from './shell/LoginScreen'

/** 已登录的桌面：这些 Provider 只在有会话时挂载，未登录时不发任何业务请求。 */
function DesktopShell() {
  const { session } = useAuth()

  // 未登录时 main.tsx 的首次目录请求会拿到 401；登录成功后桌面才挂载，
  // 必须按当前会话重新拉取，否则会一直停留在登录前的空注册表。
  useEffect(() => {
    void loadDirectory({ reset: true })
  }, [session?.userId])

  useEffect(() => installSessionExpiredBridge({ verify: verifyAndLock }), [])

  return (
    <GatewayListProvider>
      <OverviewProvider>
        <ShellProvider key={session?.userId ?? 'anonymous'}>
          <Desktop />
          <MenuBar />
          <Dock />
          <Launchpad />
        </ShellProvider>
      </OverviewProvider>
    </GatewayListProvider>
  )
}

/**
 * 登录门：生产构建下未登录只渲染锁屏，桌面（含联邦窗口）整体不挂载。
 *
 * 这样联邦子应用不会在没会话时先渲染出自己的登录页再被宿主的锁屏盖住——
 * 一处登录、一处会话，桌面里看到的每个窗口天然都是已登录态。开发构建
 * （AUTH_MODE=disabled）里 authRequired=false，直接进桌面，不挡本地调试。
 */
function AuthGate() {
  const { session, authRequired } = useAuth()
  if (authRequired && !session) return <LoginScreen />
  return <DesktopShell />
}

export function App() {
  return (
    <ToastProvider>
      {/* kit 的确认弹窗只有一份实现：挂在这里，任何一层都能直接 useConfirm() */}
      <ConfirmProvider>
        <AuthProvider>
          <SessionLockWatcher />
          <AuthGate />
        </AuthProvider>
      </ConfirmProvider>
    </ToastProvider>
  )
}
