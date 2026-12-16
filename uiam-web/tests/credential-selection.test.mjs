import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createLatestRequestGuard,
  credentialStatusMatchesSelection,
  directoryCredentialSignature,
  legacyCredentialsOutsideDirectory,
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

test('same code with a different appId forces reload and rejects old status', () => {
  const before = { code: 'dbx', appId: '21', available: true }
  const after = { code: 'dbx', appId: '99', available: true }
  const oldStatus = { appCode: 'dbx', appId: '21' }
  assert.equal(credentialStatusMatchesSelection(before, oldStatus), true)
  assert.equal(credentialStatusMatchesSelection(after, oldStatus), false)
})

test('directory signature changes when same-size rows replace app ids or access state', () => {
  const base = [
    { code: 'a', appId: '1', personalEnabled: true, personalConfigured: false },
    { code: 'b', appId: '2', personalEnabled: false, personalConfigured: true },
  ]
  const signature = directoryCredentialSignature(base)
  assert.equal(
    directoryCredentialSignature([...base].reverse()),
    signature,
    'order-only changes should not force legacy reload',
  )
  assert.notEqual(
    directoryCredentialSignature([
      base[0],
      { ...base[1], appId: '3' },
    ]),
    signature,
  )
  assert.notEqual(
    directoryCredentialSignature([
      { ...base[0], personalEnabled: false },
      base[1],
    ]),
    signature,
  )
  assert.notEqual(
    directoryCredentialSignature([
      { ...base[0], personalConfigured: true },
      base[1],
    ]),
    signature,
  )
  assert.equal(
    directoryCredentialSignature([
      { ...base[0], name: 'changed only display name' },
      base[1],
    ]),
    signature,
    'display-only changes need not refetch legacy rows',
  )
})

test('legacy classification hides visible enabled rows but keeps disabled and mismatched app ids', () => {
  const rows = [
    { appId: '21', appCode: 'dbx', enabled: true },
    { appId: '22', appCode: 'dbx', enabled: true },
    { appId: '23', appCode: 'dbx', enabled: false },
    { appId: '31', appCode: 'old', enabled: true },
  ]
  const visible = [{ code: 'dbx', appId: '21', personalConfigured: true }]
  assert.deepEqual(
    legacyCredentialsOutsideDirectory(rows, visible).map((row) => row.appId),
    ['22', '23', '31'],
  )
  assert.deepEqual(
    legacyCredentialsOutsideDirectory(rows, [{ code: 'dbx' }]).map((row) => row.appId),
    ['23', '31'],
    'old directory without appId falls back to code matching but keeps disabled rows',
  )
})

test('independent legacy epoch prevents an old list restoring deleted rows', async () => {
  const guard = createLatestRequestGuard()
  let resolveOld
  const oldRequest = guard.begin()
  const oldPromise = new Promise((resolve) => {
    resolveOld = resolve
  })
  const newRequest = guard.begin()
  const latestRows = []
  const newPromise = Promise.resolve(latestRows)
  assert.equal(guard.isLatest(oldRequest), false)
  assert.equal(guard.isLatest(newRequest), true)
  resolveOld([{ personalCredentialId: 'stale' }])
  const oldRows = await oldPromise
  const currentRows = await newPromise
  const accepted = guard.isLatest(oldRequest) ? oldRows : currentRows
  assert.deepEqual(accepted, [])
})
