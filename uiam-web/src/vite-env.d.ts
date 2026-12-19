/// <reference types="vite/client" />

/**
 * 本项目的环境变量（值写在 `.env.development` / `.env.production`）。
 *
 * 只声明**真的会读**的那一个：vite 自带 `ImportMetaEnv` 的索引签名是 `any`，
 * 不声明的话 `import.meta.env.VITE_API_BAES` 这种拼错也会静默通过。
 */
interface ImportMetaEnv {
  /**
   * 接口「服务名段」前缀。
   *
   * - 开发：留空 —— vite 把 `/uiam` 直反代到 uiam-svr，路径就是内部路径
   * - 生产：`/uiam-svr` —— 网关按服务名分流，剥掉第一段后转发给 uiam-svr
   */
  readonly VITE_API_BASE?: string
  /**
   * adm 的「服务名段」前缀，应用目录（`/adm/app/directory`）走它。
   *
   * - 开发：留空 —— vite 把 `/adm` 反代到本机 adm-svr
   * - 生产：`/adm-rs-svr` —— 与 `VITE_AUTH_BASE` 同一个服务前缀，但不带 `/adm`
   */
  readonly VITE_ADM_API_BASE?: string
  /** OSS 服务名前缀；开发留空走 Vite 代理，生产默认 `/oss-rs-svr` */
  readonly VITE_OSS_API_BASE?: string
  /** 顶部站点标题的部署兜底；全局配置以 uiam_option 为准 */
  readonly VITE_SITE_NAME?: string
  /** 顶部站点图标的部署兜底；全局配置以 uiam_option 为准 */
  readonly VITE_SITE_ICON?: string
  /**
   * 偏好配置中心地址。留空使用 `${VITE_API_BASE}/uiam/preferences`；
   * 启动时 GET 快照、改动防抖 PUT，失败静默回退 localStorage。
   */
  readonly VITE_PREFERENCES_URL?: string
  /** 天气接口地址；留空用 Open-Meteo 公共接口（免密钥） */
  readonly VITE_WEATHER_URL?: string
  /** 城市名查经纬度的地理编码接口；留空用 Open-Meteo Geocoding */
  readonly VITE_GEOCODING_URL?: string
  /** 外部控制台地址覆盖（开发联调用；留空走同源 /xxx-web/ 前缀） */
  readonly VITE_MSG_WEB_URL?: string
  readonly VITE_ALARM_WEB_URL?: string
  readonly VITE_DBZ_WEB_URL?: string
  readonly VITE_SYN_WEB_URL?: string
  readonly VITE_ADM_WEB_URL?: string
  readonly VITE_DTW_WEB_URL?: string
  readonly VITE_JOBX_WEB_URL?: string
  readonly VITE_IEH_WEB_URL?: string
  readonly VITE_DCC_WEB_URL?: string
  readonly VITE_OSS_WEB_URL?: string
  readonly VITE_PONG_WEB_URL?: string
  readonly VITE_SMW_WEB_URL?: string
  /** smw 接口前缀：桌面待办角标直接查工作流收件箱，不走前端代理 */
  readonly VITE_SMW_API_BASE?: string
  /** 联邦：开发期各子应用 remoteEntry.js 的绝对地址（生产走同源前缀） */
  readonly VITE_SYN_REMOTE_ENTRY?: string
  readonly VITE_MSG_REMOTE_ENTRY?: string
  readonly VITE_ALARM_REMOTE_ENTRY?: string
  readonly VITE_DBZ_REMOTE_ENTRY?: string
  readonly VITE_ADM_REMOTE_ENTRY?: string
  readonly VITE_DTW_REMOTE_ENTRY?: string
  readonly VITE_JOBX_REMOTE_ENTRY?: string
  readonly VITE_IEH_REMOTE_ENTRY?: string
  readonly VITE_DCC_REMOTE_ENTRY?: string
  readonly VITE_OSS_REMOTE_ENTRY?: string
  readonly VITE_PONG_REMOTE_ENTRY?: string
  readonly VITE_SMW_REMOTE_ENTRY?: string
}

/** 联邦模块在构建期由 @module-federation/vite 解析，这里只给 TS 一份形状 */
interface FederatedAppProps {
  theme?: 'light' | 'dark'
  initialPath?: string
  onRoute?: (path: string, title: string) => void
  navRef?: { current: { go: (path: string) => void } | null }
}

declare module 'syn-web/syn-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'msg-web/msg-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'alarm-web/alarm-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'dbz-web/dbz-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'adm-web/adm-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'dtw-web/dtw-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'jobx-web/jobx-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'oss-web/oss-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'dcc-web/dcc-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'ieh-web/ieh-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'pong-web/pong-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}

declare module 'smw-web/smw-app' {
  import type { ComponentType } from 'react'
  const App: ComponentType<FederatedAppProps>
  export default App
}
