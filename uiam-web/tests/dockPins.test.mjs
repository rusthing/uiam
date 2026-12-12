import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parsePinPreference,
  pinStorageKey,
  reconcilePinned,
} from '../src/shell/dockPins.ts'

const DEFAULTS = ['gateway', 'msg', 'settings']
const ALL = ['adm', 'gateway', 'msg', 'settings', 'about']

function reconcile(ids, catalog, available = ALL) {
  return reconcilePinned(
    { ids, catalog },
    { available, catalog: available },
    DEFAULTS,
  )
}

test('首次目录保留默认固定项，不额外塞入全部应用', () => {
  const next = reconcile(DEFAULTS, [])
  assert.deepEqual(next.ids, DEFAULTS)
  assert.deepEqual(next.catalog, ALL)
})

test('故障后迁移出的空选择在首次目录到达时恢复默认', () => {
  const next = reconcile([], [])
  assert.deepEqual(next.ids, DEFAULTS)
})

test('受限角色的默认项都不可见时，补入唯一授权应用', () => {
  const next = reconcile([], [], ['adm'])
  assert.deepEqual(next.ids, ['adm'])
  assert.deepEqual(next.catalog, ['adm'])
})

test('授权收窄时保留隐藏选择，并补入新的可用应用', () => {
  const next = reconcile(['gateway'], ALL, ['adm'])
  assert.deepEqual(next.ids, ['gateway', 'adm'])
  assert.deepEqual(next.catalog, ['adm'])
})

test('同一授权范围内手动清空后，刷新不自动复活固定项', () => {
  const next = reconcile([], ['adm'], ['adm'])
  assert.deepEqual(next.ids, [])
  assert.deepEqual(next.catalog, ['adm'])
})

test('仅新增应用不会打乱现有固定栏', () => {
  const previousCatalog = ['gateway', 'msg', 'settings']
  const next = reconcile(['msg'], previousCatalog, [...previousCatalog, 'adm'])
  assert.deepEqual(next.ids, ['msg'])
})

test('存储解析兼容数组、对象和脏数据', () => {
  assert.deepEqual(parsePinPreference('["gateway"]'), { ids: ['gateway'], catalog: [] })
  assert.deepEqual(parsePinPreference('{"ids":["adm"],"catalog":["adm"]}'), {
    ids: ['adm'],
    catalog: ['adm'],
  })
  assert.equal(parsePinPreference('{broken'), null)
  assert.equal(parsePinPreference('null'), null)
})

test('固定栏存储 key 按用户隔离', () => {
  assert.equal(pinStorageKey('uiam-dock-pinned', '2'), 'uiam-dock-pinned:2')
  assert.equal(pinStorageKey('uiam-dock-pinned', ''), 'uiam-dock-pinned:anonymous')
})
