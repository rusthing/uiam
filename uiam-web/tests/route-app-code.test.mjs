import test from 'node:test'
import assert from 'node:assert/strict'
import { asRoutePayload, isValidAppCode, normalizeAppCode } from '../src/lib/payload.ts'

function route(overrides = {}) {
  return {
    id: '1',
    listenerId: '10',
    sortNo: 1,
    name: 'consul',
    matcherJson: '{"type":"Prefix","urn":["/consul"]}',
    toJson: '{"type":"Static","unknown":{"keep":true}}',
    logJson: null,
    filtersJson: null,
    timeoutJson: null,
    limitJson: null,
    apiJson: null,
    appCode: 'consul-ui',
    auth: null,
    enabled: true,
    createrId: '1',
    createMs: 0,
    updaterId: '1',
    updateMs: 0,
    ...overrides,
  }
}

test('应用编码格式与清空归一化', () => {
  assert.equal(isValidAppCode('consul-ui'), true)
  assert.equal(isValidAppCode('app-1'), true)
  assert.equal(isValidAppCode(''), true)
  assert.equal(isValidAppCode(null), true)
  assert.equal(isValidAppCode('Bad_Code'), false)
  assert.equal(isValidAppCode('a'.repeat(51)), false)
  assert.equal(normalizeAppCode('  consul-ui  '), 'consul-ui')
  assert.equal(normalizeAppCode('   '), null)
})

test('全量更新 payload 保留 appCode 和未知 JSON 文本', () => {
  const original = route()
  const payload = asRoutePayload(original)
  assert.equal(payload.appCode, 'consul-ui')
  assert.equal(payload.toJson, original.toJson)
  assert.equal(payload.matcherJson, original.matcherJson)

  const cleared = asRoutePayload(route({ appCode: null }))
  assert.equal(cleared.appCode, null)
})
