/**
 * 联邦适配器（POC）：加载远端页面级模块，像内部应用一样活在桌面窗口里。
 *
 * 与 iframe 的差别：React 是单例，宿主直接把 theme / 初始路由 / 标题回调
 * 作为 props 交给远端组件，不再需要 postMessage 握手。代价是远端不可用会
 * 把错误抛到宿主的渲染树里，所以这里必须有 ErrorBoundary 和独立打开出口。
 */
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import { createInstance, getInstance, type ModuleFederation } from '@module-federation/runtime'
import { currentTheme, subscribeTheme, type Theme } from '../../lib/theme'
import { onWindowNav, recordRoute } from '../../shell/navigation'
import { useShellActions, useShellRoutes } from '../../shell/state'
import type { AppMeta } from '../meta'

/**
 * 远端应用交回来的导航入口。远端在自己的 MemoryRouter 里用 `useNavigate` 实现，
 * 宿主拿到它就只换当前页，不重挂——窗口里的展开状态、表单草稿都还在。
 */
export interface FederatedNavApi {
  go: (path: string) => void
}

// 静态 specifier 让联邦插件在构建期把它们登记成远程模块；真正的代码运行时才取。
// 必须是字面量（不能 import(`./${name}`)），否则构建期扫描不到、运行时也解析不了。
//
// 这里存的是「加载器」而不是 lazy 组件本身：React.lazy 会把首次 import 的结果
// （含失败）缓存进内部 payload，同一个 lazy 对象重试不会重新 import。真正的重试
// 必须由 FederationApp 在 retry 变化时重新 lazy(loader) 生成一个新对象。
const REMOTE_LOADERS: Record<string, () => Promise<{ default: ComponentType<any> }>> = {
  syn: () => import('syn-web/syn-app'),
  msg: () => import('msg-web/msg-app'),
  alarm: () => import('alarm-web/alarm-app'),
  dbz: () => import('dbz-web/dbz-app'),
  adm: () => import('adm-web/adm-app'),
  dtw: () => import('dtw-web/dtw-app'),
  jobx: () => import('jobx-web/jobx-app'),
  oss: () => import('oss-web/oss-app'),
  dcc: () => import('dcc-web/dcc-app'),
  ieh: () => import('ieh-web/ieh-app'),
  pong: () => import('pong-web/pong-app'),
  smw: () => import('smw-web/smw-app'),
}

/**
 * 宿主联邦实例。
 *
 * vite 插件在构建期已用 `name: 'uiam-web'` 建好实例并注册了全部静态 remote 与
 * React 单例；这里只复用它，绝不 `init()` 一个同名新实例去覆盖 shareScope——
 * 那样每个动态 remote 都会拿到自己的 React 副本，hooks 立刻炸。
 * 极少数情况下（测试环境、插件初始化前）拿不到实例才兜底建一个独立实例：它没有
 * 宿主的 React share scope，子应用会用自己的 React 副本，仅用于不让页面白屏。
 */
function hostFederation(): ModuleFederation {
  return (
    getInstance((instance) => instance.options?.name === 'uiam-web') ??
    createInstance({ name: 'uiam-web-fallback', remotes: [], shared: {} })
  )
}

/**
 * 按 adm 下发的坐标动态加载一个远程应用。
 *
 * `registerRemotes` 是幂等的（同名同 entry 不重复注册），但 force=true 让后台改了
 * remoteEntry 地址后能立刻生效，不必刷新整页。
 */
async function loadFederated(
  remote: { name: string; module: string; entry: string },
): Promise<{ default: ComponentType<any> }> {
  const host = hostFederation()
  host.registerRemotes(
    [{ name: remote.name, entry: remote.entry, type: 'module', shareScope: 'default' }],
    { force: true },
  )
  const loaded = await host.loadRemote(`${remote.name}/${remote.module}`)
  if (!loaded) {
    throw new Error(`远程模块 ${remote.name}/${remote.module} 返回空`)
  }
  // 子应用暴露的是 React 组件；兼容 ESM 默认导出与 CJS 的 module.exports
  const mod = loaded as { default?: ComponentType<any> } | ComponentType<any>
  return { default: (mod as { default?: ComponentType<any> }).default ?? (mod as ComponentType<any>) }
}

interface BoundaryState {
  error: Error | null
}

class FederationBoundary extends Component<
  { app: AppMeta; onRetry: () => void; children: ReactNode },
  BoundaryState
> {
  state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[federation] ${this.props.app.id} 加载失败`, error, info.componentStack)
  }

  render() {
    const { app, children, onRetry } = this.props
    if (this.state.error) {
      return (
        <div className="pane">
          <div className="pane-title">{app.name} 暂时无法在桌面中打开</div>
          <div className="pane-desc">
            远程模块加载失败：{this.state.error.message}。可以先在新标签页继续使用。
          </div>
          <div className="federation-actions">
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => {
                this.setState({ error: null })
                onRetry()
              }}
            >
              重试加载
            </button>
            {app.url && (
              <a className="btn" href={app.url} target="_blank" rel="noreferrer">
                独立打开
              </a>
            )}
          </div>
        </div>
      )
    }
    return children
  }
}

export function FederationApp({ app }: { app: AppMeta }) {
  const theme = useSyncExternalStore<Theme>(subscribeTheme, currentTheme, () => 'light')
  // 只订阅稳定动作 + 低频路由表。整份 ShellContext 会在聚焦 / 改大小时每帧换新，
  // 这里一旦订阅，每一扇已打开的联邦窗口都要把整棵远程应用重渲染一遍——这正是
  // 「多开几个窗体就卡」的主要放大器。
  const { setWinTitle, setWinPath } = useShellActions()
  const routes = useShellRoutes()
  // openApp(id, route) 的覆盖（账户菜单「个人中心」跳 adm /profile）；没有则用 meta 默认。
  const initialPath = routes[app.id] ?? app.route ?? '/'
  const onRoute = useCallback(
    (path: string, title: string) => {
      setWinTitle(app.id, title || app.name)
      // 记下窗口内部路由：「在新页面打开」用它把用户送到同一页，前进 / 后退历史也
      // 靠它入栈——联邦应用的路由被关在它自己的 MemoryRouter 里，宿主拿不到任何
      // 别的信号，不在这里回报就永远是「只有入口一条、两个按钮全灰」。
      if (path) {
        setWinPath(app.id, path)
        recordRoute(app.id, path)
      }
    },
    [app.id, app.name, setWinTitle, setWinPath],
  )

  /**
   * 标题栏的前进 / 后退。
   *
   * 两条路，按远端的能力降级：
   * 1. 远端通过 `navRef` 交了 `go(path)`（现在的入口都有）——直接让它在自己的
   *    MemoryRouter 里换页，状态保留，和点应用内菜单是同一条路。
   * 2. 拿不到（旧版本远端模块、或组件还没挂载）——用新 key 重挂远端组件、把
   *    `initialEntries` 指到目标路径。MemoryRouter 只在挂载时读入口，只能这么来。
   * key 用 history 给的全局序号，连点同一条路径也会真的重新挂载，不会因为 key 没变
   * 而按了没反应。重挂后应用回报的同一路径会被 history 里的 expected 消费掉，
   * 不会把栈撑长。
   */
  const navRef = useRef<FederatedNavApi | null>(null)
  const [jump, setJump] = useState<{ path: string; seq: number } | null>(null)
  useEffect(
    () =>
      onWindowNav(app.id, (_dir, path, seq) => {
        if (navRef.current) {
          navRef.current.go(path)
          return
        }
        setJump({ path, seq })
      }),
    [app.id],
  )

  // retry 变化时重新 lazy()，生成 payload 干净的新组件：这样重试才会真正重新
  // import() 远程入口，而不是复用缓存了失败结果的旧 lazy 对象。
  const [retry, setRetry] = useState(0)
  const handleRetry = useCallback(() => setRetry((n) => n + 1), [])
  // 依赖用坐标字符串而不是 remote 对象：目录重建时 fromRow 每次都造新对象，按对象
  // 依赖会让已开窗口无谓重挂、丢掉表单草稿。值没变就不重建 lazy。
  const remoteKey = app.remote
    ? `${app.remote.name}/${app.remote.module}@${app.remote.entry}`
    : ''
  const RemoteApp = useMemo(() => {
    // 存量内置联邦应用继续走编译期静态 loader（零回归）；只有静态表里没有的
    // 新应用才用 adm 下发的坐标动态注册。这样静态表可以被逐步清掉而不影响现有桌面。
    const staticLoader = REMOTE_LOADERS[app.id]
    const remote = app.remote
    const loader = staticLoader ?? (remote ? () => loadFederated(remote) : undefined)
    return loader ? lazy(loader) : null
    // remoteKey 覆盖了 app.remote 的全部内容；app.remote 故意不进依赖（见上）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id, remoteKey, retry])

  if (!RemoteApp) {
    return (
      <div className="pane">
        <div className="pane-title">{app.name} 的联邦模块未登记</div>
        <div className="pane-desc">该应用尚未在联邦注册表里配置远程组件。</div>
      </div>
    )
  }

  return (
    <div className="federation-app">
      <FederationBoundary app={app} onRetry={handleRetry}>
        <Suspense
          fallback={
            <div className="pane">
              <div className="pane-title">正在加载 {app.name}…</div>
              <div className="pane-desc">远程模块首次加载，失败会自动给出独立打开入口。</div>
            </div>
          }
        >
          <RemoteApp
            // 前进 / 后退时靠 key 变化重挂远端组件，MemoryRouter 才会重新读入口
            key={jump ? `nav-${jump.seq}` : 'entry'}
            theme={theme}
            initialPath={jump?.path ?? initialPath}
            onRoute={onRoute}
            navRef={navRef}
          />
        </Suspense>
      </FederationBoundary>
    </div>
  )
}
