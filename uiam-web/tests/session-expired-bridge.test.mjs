import test from 'node:test'
import assert from 'node:assert/strict'
import { installSessionExpiredBridge } from '../src/lib/session-expired-bridge.ts'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

test('多个联邦 401 合并为一次宿主复核，卸载后停止监听', async () => {
  const target = new EventTarget()
  const reasons = []
  let now = 1_000
  const uninstall = installSessionExpiredBridge({
    target,
    now: () => now,
    verify: async reason => { reasons.push(reason) },
  })

  target.dispatchEvent(new CustomEvent('rusthing:session-expired', { detail: { source: 'smw', status: 401 } }))
  target.dispatchEvent(new CustomEvent('rusthing:session-expired', { detail: { source: 'pong', status: 401 } }))
  await flush()
  assert.equal(reasons.length, 1)
  assert.match(reasons[0], /smw/)

  now += 1_001
  target.dispatchEvent(new CustomEvent('rusthing:session-expired', { detail: { path: '/smw/instance/page' } }))
  await flush()
  assert.equal(reasons.length, 2)
  assert.match(reasons[1], /\/smw\/instance\/page/)

  uninstall()
  now += 1_001
  target.dispatchEvent(new CustomEvent('rusthing:session-expired'))
  await flush()
  assert.equal(reasons.length, 2)
})

test('复核失败不会产生未处理 rejection，结束后允许下次重试', async () => {
  const target = new EventTarget()
  let calls = 0
  let now = 0
  const uninstall = installSessionExpiredBridge({
    target,
    now: () => now,
    verify: async () => {
      calls += 1
      if (calls === 1) throw new Error('probe unavailable')
    },
  })

  target.dispatchEvent(new Event('rusthing:session-expired'))
  await flush()
  await flush()
  assert.equal(calls, 1)

  now = 1_001
  target.dispatchEvent(new Event('rusthing:session-expired'))
  await flush()
  assert.equal(calls, 2)
  uninstall()
})
