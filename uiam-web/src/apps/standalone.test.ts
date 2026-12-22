import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openInNewPage, standaloneUrl } from './standalone'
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

describe('openInNewPage', () => {
  const win = () => (globalThis as unknown as { window: Record<string, unknown> }).window

  afterEach(() => {
    delete win().open
  })

  it('声明意图时不碰标签页，reveal 后才真正打开目标地址', () => {
    const child = { opener: 'opener' as unknown }
    const open = vi.fn(() => child)
    win().open = open

    const page = openInNewPage(app('/msg-web'), '/rules/7')
    expect(page.result).toBe('ready')
    expect(open).not.toHaveBeenCalled()

    expect(page.reveal()).toBe('opened')
    expect(open).toHaveBeenCalledWith('http://uiam.lhlj-prod/msg-web/rules/7', '_blank')
    expect(child.opener).toBeNull()

    // 动画被打断 / 连点时可能重复调用，不能开出第二个标签页
    expect(page.reveal()).toBe('opened')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('弹窗被拦截时 reveal 返回 blocked，供调用方撤销退场', () => {
    const open = vi.fn(() => null)
    win().open = open

    const page = openInNewPage(app('/msg-web'))
    expect(page.result).toBe('ready')
    expect(open).not.toHaveBeenCalled()
    expect(page.reveal()).toBe('blocked')
    expect(page.reveal()).toBe('blocked')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('没有独立地址时返回 unsupported，不抢占标签页', () => {
    const open = vi.fn()
    win().open = open

    const page = openInNewPage(app())
    expect(page.result).toBe('unsupported')
    expect(open).not.toHaveBeenCalled()
    expect(page.reveal()).toBe('unsupported')
  })
})
