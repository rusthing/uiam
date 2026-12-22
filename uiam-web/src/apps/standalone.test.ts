import { beforeAll, describe, expect, it } from 'vitest'
import { standaloneUrl } from './standalone'
import type { AppMeta } from './meta'

/** standaloneUrl 只用到 `window.location.origin`，其余交给 `new URL` 解析 */
beforeAll(() => {
  ;(globalThis as unknown as { window: unknown }).window = {
    location: { origin: 'http://uiam.lhlj-prod' },
  }
})

function app(url?: string, route?: string): AppMeta {
  return { id: 'demo', name: '演示', desc: '', tone: {} as AppMeta['tone'], w: 1, h: 1, url, route }
}

describe('standaloneUrl', () => {
  it('目录型入口无子路由时保留尾斜杠', () => {
    expect(standaloneUrl(app('/msg-web'))).toBe('http://uiam.lhlj-prod/msg-web/')
    expect(standaloneUrl(app('/msg-web/'))).toBe('http://uiam.lhlj-prod/msg-web/')
  })

  it('文件型入口原样打开，不补尾斜杠', () => {
    expect(standaloneUrl(app('/magic-api/magic/web/index.html'))).toBe(
      'http://uiam.lhlj-prod/magic-api/magic/web/index.html',
    )
    expect(standaloneUrl(app('/magic-api/magic/web/index.html/'))).toBe(
      'http://uiam.lhlj-prod/magic-api/magic/web/index.html',
    )
  })

  it('目录型入口拼上窗口回报的子路由', () => {
    expect(standaloneUrl(app('/msg-web'), '/rules/7')).toBe('http://uiam.lhlj-prod/msg-web/rules/7')
  })

  it('文件型入口不吃子路由，也不拼出 index.html/xxx', () => {
    expect(standaloneUrl(app('/magic-api/magic/web/index.html'), '/rules/7')).toBe(
      'http://uiam.lhlj-prod/magic-api/magic/web/index.html',
    )
  })

  it('path 没回报时用 meta 的 route 兜底', () => {
    expect(standaloneUrl(app('/msg-web', '/rules'))).toBe('http://uiam.lhlj-prod/msg-web/rules')
  })

  it('跨源绝对地址保留 host、query 与 hash', () => {
    expect(standaloneUrl(app('http://lhlj-prod:40198/magic-api/magic/web/index.html'))).toBe(
      'http://lhlj-prod:40198/magic-api/magic/web/index.html',
    )
    expect(standaloneUrl(app('http://lhlj-prod:40198/console/?x=1#/home'))).toBe(
      'http://lhlj-prod:40198/console/?x=1#/home',
    )
  })

  it('没有 url 的内置面板没有独立页面', () => {
    expect(standaloneUrl(app())).toBeNull()
  })
})
