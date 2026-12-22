import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { federation } from '@module-federation/vite'

// 开发期把 /uiam 反代到本机 uiam-svr（9002），生产由网关按**服务名前缀**
// `/uiam-svr` 转发并剥掉第一段，两边都不需要 CORS 配置——这也是 uiam 自己发布出去
// 的那份 TOML 在做的事。
//
// ⚠️ 两个前缀是两件事，别混：
//   · `/uiam`     —— uiam-svr **内部**路由前缀（ctrl 名首段推导出来的），开发期直接反代它
//   · `/uiam-svr` —— 网关上的**服务名**前缀，生产接口基地址（见 `.env.production`
//                    的 VITE_API_BASE），网关 StripPrefix 之后剩下的才是 `/uiam/...`
//
// 生产静态站挂在 gatex 的 static/uiam-web/ 下，路由前缀就是 /uiam-web，
// 所以构建产物的资源引用必须带这个前缀（与 adm-rs-web / syn-web 等一致）；
// dev 仍挂根路径，localhost:5183/ 直接可开。
//
// 联邦远程入口：生产走同源 /<app>-web/remoteEntry.js；开发跨 dev server 时
// 用 VITE_<APP>_REMOTE_ENTRY 指向对应子应用（端口见各端 vite.config）。
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, '.', '')
  // 生产走同源静态前缀下的 remoteEntry.js；开发跨 dev server 时用 VITE_XXX_REMOTE_ENTRY 覆盖。
  // 注意 adm/dtw 的前缀带 -rs（/adm-rs-web/、/dtw-rs-web/），不能靠应用名拼出来。
  const remoteEntry = (prodPath: string, envKey: string, devDefault: string) =>
    command === 'build' ? prodPath : env[envKey]?.trim() || devDefault
  const sharedReact = { singleton: true, allowNodeModulesSuffixMatch: true } as const

  return {
    base: command === 'build' ? '/uiam-web/' : '/',
    plugins: [
      federation({
        name: 'uiam-web',
        // 与其余子应用一致：入口文件名固定，部署脚本与网关静态路径都按 remoteEntry.js 校验
        filename: 'remoteEntry.js',
        remotes: {
          'syn-web': {
            type: 'module',
            name: 'syn-web',
            entry: remoteEntry('/syn-web/remoteEntry.js', 'VITE_SYN_REMOTE_ENTRY', 'http://localhost:5182/remoteEntry.js'),
            shareScope: 'default',
          },
          'msg-web': {
            type: 'module',
            name: 'msg-web',
            entry: remoteEntry('/msg-web/remoteEntry.js', 'VITE_MSG_REMOTE_ENTRY', 'http://localhost:5175/remoteEntry.js'),
            shareScope: 'default',
          },
          'alarm-web': {
            type: 'module',
            name: 'alarm-web',
            entry: remoteEntry('/alarm-web/remoteEntry.js', 'VITE_ALARM_REMOTE_ENTRY', 'http://localhost:5176/remoteEntry.js'),
            shareScope: 'default',
          },
          'dbz-web': {
            type: 'module',
            name: 'dbz-web',
            entry: remoteEntry('/dbz-web/remoteEntry.js', 'VITE_DBZ_REMOTE_ENTRY', 'http://localhost:5174/remoteEntry.js'),
            shareScope: 'default',
          },
          // adm/dtw 的静态前缀带 -rs（见各自 .env.production 的 PUBLIC_BASE
          // 与 gatex 的 static bases），与 meta.url 一致，不能靠应用名拼。
          'adm-web': {
            type: 'module',
            name: 'adm-web',
            entry: remoteEntry('/adm-rs-web/remoteEntry.js', 'VITE_ADM_REMOTE_ENTRY', 'http://localhost:5181/remoteEntry.js'),
            shareScope: 'default',
          },
          'dtw-web': {
            type: 'module',
            name: 'dtw-web',
            entry: remoteEntry('/dtw-rs-web/remoteEntry.js', 'VITE_DTW_REMOTE_ENTRY', 'http://localhost:5186/remoteEntry.js'),
            shareScope: 'default',
          },
          'jobx-web': {
            type: 'module',
            name: 'jobx-web',
            entry: remoteEntry('/jobx-web/remoteEntry.js', 'VITE_JOBX_REMOTE_ENTRY', 'http://localhost:5180/remoteEntry.js'),
            shareScope: 'default',
          },
          'oss-web': {
            type: 'module',
            name: 'oss-web',
            entry: remoteEntry('/oss-web/remoteEntry.js', 'VITE_OSS_REMOTE_ENTRY', 'http://localhost:5179/remoteEntry.js'),
            shareScope: 'default',
          },
          'dcc-web': {
            type: 'module',
            name: 'dcc-web',
            entry: remoteEntry('/dcc-web/remoteEntry.js', 'VITE_DCC_REMOTE_ENTRY', 'http://localhost:5177/remoteEntry.js'),
            shareScope: 'default',
          },
          'ieh-web': {
            type: 'module',
            name: 'ieh-web',
            entry: remoteEntry('/ieh-web/remoteEntry.js', 'VITE_IEH_REMOTE_ENTRY', 'http://localhost:5178/remoteEntry.js'),
            shareScope: 'default',
          },
          'pong-web': {
            type: 'module',
            name: 'pong-web',
            entry: remoteEntry('/pong-web/remoteEntry.js', 'VITE_PONG_REMOTE_ENTRY', 'http://localhost:5189/remoteEntry.js'),
            shareScope: 'default',
          },
          'smw-web': {
            type: 'module',
            name: 'smw-web',
            entry: remoteEntry('/smw-web/remoteEntry.js', 'VITE_SMW_REMOTE_ENTRY', 'http://localhost:5188/remoteEntry.js'),
            shareScope: 'default',
          },
        },
        shared: {
          react: sharedReact,
          'react/jsx-runtime': sharedReact,
          'react-dom': sharedReact,
          'react-dom/client': sharedReact,
        },
        manifest: true,
        dts: false,
        // 不生成 @mf-types 类型包：同一 workspace 内各端直接引用源码类型，运行时不消费该 zip；
        // 构建容器里没有 zip 命令，插件只会留下 0 字节 @mf-types.zip 并让 mf-manifest 指向它。
      }),
      react(),
      tailwindcss(),
    ],
    // 与其余各端一致：`@/` 指向 src，frontend-kit 的共享元件用它做裸导入
    resolve: {
      alias: {
        '@': decodeURIComponent(new URL('./src', import.meta.url).pathname),
      },
    },
    server: {
      port: 5183,
      strictPort: false,
      proxy: {
        '/uiam': {
          target: env.VITE_PROXY_TARGET?.trim() || 'http://127.0.0.1:9009',
          changeOrigin: true,
        },
        // 联邦窗口里 dcc-web 的请求落在宿主源（uiam），开发态没有网关，
        // 这里把它反代给 dcc-svr；生产由网关的 /dcc-svr 前缀接管。
        '/dcc': {
          target: env.VITE_DCC_PROXY_TARGET?.trim() || 'http://127.0.0.1:9013',
          changeOrigin: true,
        },
        // 联邦窗口里 ieh-web 的请求落在宿主源（uiam），开发态没有网关，
        // 这里把它反代给 ieh-svr；生产由网关的 /ieh-svr 前缀接管。
        '^/ieh/': {
          target: env.VITE_IEH_PROXY_TARGET?.trim() || 'http://127.0.0.1:9014',
          changeOrigin: true,
        },
        // 联邦窗口里 oss-web 的请求落在宿主源（uiam），开发态没有网关：
        // 它与生产一样带服务名前缀 /oss-svr，这里剥掉后转给 oss-svr（9840）。
        // 不用 /api：adm / syn 的 dev 也在用， Federated 下会互相抢反代。
        '/oss-svr': {
          target: env.VITE_OSS_PROXY_TARGET?.trim() || 'http://127.0.0.1:9840',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/oss-svr/, ''),
        },
        // /oss/* 原样反代，便于直接调试后端路由。
        '/oss': {
          target: env.VITE_OSS_PROXY_TARGET?.trim() || 'http://127.0.0.1:9840',
          changeOrigin: true,
        },
        // 「从 adm 拉取验签公钥」：开发态没有网关，直接反代 adm-svr（9007）。
        // 生产走同源 /adm-rs-svr/adm/auth/public-key，由网关 StripPrefix 后落到 adm。
        '/adm-rs-svr': {
          target: env.VITE_ADM_PROXY_TARGET?.trim() || 'http://127.0.0.1:9007',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/adm-rs-svr/, ''),
        },
        '/adm': {
          target: env.VITE_ADM_PROXY_TARGET?.trim() || 'http://127.0.0.1:9007',
          changeOrigin: true,
        },
        // 桌面个人消息：开发态直连 msg-svr，WS 与 HTTP 共用 /msg 前缀。
        // 生产走 /msg-rs-svr，由网关剥离服务名前缀。
        '/msg': {
          target: env.VITE_MSG_PROXY_TARGET?.trim() || 'http://127.0.0.1:9002',
          changeOrigin: true,
          ws: true,
          // 仅开发免登录模式：浏览器 WebSocket 不能自定义 X-User-Id，
          // 由本地代理补固定系统账号。显式配置 VITE_DEV_USER_ID 可用于联调；
          // required 模式不覆盖网关注入/真实会话身份。
          headers: env.VITE_AUTH_MODE === 'required' && !env.VITE_DEV_USER_ID?.trim()
            ? undefined
            : { 'X-User-Id': env.VITE_DEV_USER_ID?.trim() || '0' },
        },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
    },
  }
})
