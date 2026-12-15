import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createLatestRequestGuard,
  credentialStatusMatchesSelection,
} from '../src/apps/credentialSelection.ts'

const a = { appCode: 'a', appId: '101' }
const b = { appCode: 'b', appId: '202' }

test('late A response is rejected after switching to B', () => {
  const guard = createLatestRequestGuard()
  const requestA = guard.begin()
  let selected = { code: 'a', appId: '101', available: true }
  assert.equal(credentialStatusMatchesSelection(selected, a), true)

  // B load begins before A resolves.
  const requestB = guard.begin()
  selected = { code: 'b', appId: '202', available: true }
  assert.equal(guard.isLatest(requestA), false)
  assert.equal(guard.isLatest(requestB), true)
  assert.equal(credentialStatusMatchesSelection(selected, a), false)
  assert.equal(credentialStatusMatchesSelection(selected, b), true)
})

test('A removed from directory invalidates status even before selected code changes', () => {
  const selected = { code: 'a', appId: '101', available: false }
  assert.equal(credentialStatusMatchesSelection(selected, a), false)
})

test('app id mismatch is rejected even if code is stale or duplicated', () => {
  const selected = { code: 'a', appId: '999', available: true }
  assert.equal(credentialStatusMatchesSelection(selected, a), false)
})

test('request epoch can invalidate an in-flight read on unmount/reset', () => {
  const guard = createLatestRequestGuard()
  const request = guard.begin()
  assert.equal(guard.isLatest(request), true)
  guard.begin()
  assert.equal(guard.isLatest(request), false)
})
