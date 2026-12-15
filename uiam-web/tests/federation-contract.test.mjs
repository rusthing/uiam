import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const web = resolve(here, '..')
const read = (path) => readFileSync(resolve(web, path), 'utf8')

const apps = {
  adm: 'adm-web',
  jobx: 'jobx-web',
  dtw: 'dtw-web',
  syn: 'syn-web',
  oss: 'oss-web',
  msg: 'msg-web',
  alarm: 'alarm-web',
  dbz: 'dbz-web',
  dcc: 'dcc-web',
  ieh: 'ieh-web',
  pong: 'pong-web',
  smw: 'smw-web',
}

test('全部业务应用都有静态 loader、remote 坐标和外观参考项', () => {
  const loader = read('src/apps/adapters/FederationApp.tsx')
  const vite = read('vite.config.ts')
  const meta = read('src/apps/meta.ts')
  const env = read('src/vite-env.d.ts')

  for (const [app, remote] of Object.entries(apps)) {
    assert.match(loader, new RegExp(`${app}: \\(\\) => import\\('${remote}/${app}-app'\\)`), `${app} 缺少 loader`)
    assert.match(vite, new RegExp(`'${remote}':\\s*\\{`), `${app} 缺少 Vite remote`)
    assert.match(env, new RegExp(`declare module '${remote}/${app}-app'`), `${app} 缺少模块类型`)

    const start = meta.indexOf(`id: '${app}'`)
    assert.ok(start >= 0, `${app} 缺少外观参考项`)
    const block = meta.slice(start, start + 900)
    assert.match(block, /mode: 'federation'/, `${app} 应为 federation`)
    assert.match(block, /w: 1680/, `${app} 默认宽度应为 1680`)
    assert.match(block, /h: 920/, `${app} 默认高度应为 920`)
    assert.match(block, /url: webUrl\(/, `${app} 缺少独立打开出口`)
  }
})

test('宿主向 remote 传递完整运行时 props，并优先使用 navRef 导航', () => {
  const adapter = read('src/apps/adapters/FederationApp.tsx')
  const env = read('src/vite-env.d.ts')
  assert.match(env, /navRef\?: \{ current: \{ go: \(path: string\) => void \} \| null \}/)
  for (const prop of ['theme={theme}', 'initialPath=', 'onRoute={onRoute}', 'navRef={navRef}']) {
    assert.ok(adapter.includes(prop), `RemoteApp 缺少 ${prop}`)
  }
  assert.match(adapter, /if \(navRef\.current\) \{\s*navRef\.current\.go\(path\)/)
})
