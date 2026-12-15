import test from 'node:test'
import assert from 'node:assert/strict'
import { rawJsonIntegerField } from '../src/lib/format.ts'

test('从 SSE 原始 JSON 保留超出安全整数范围的 deliveryId', () => {
  const raw = '{"deliveryId":4250589853036146689,"title":"测试","content":"正文"}'
  assert.equal(rawJsonIntegerField(raw, 'deliveryId'), '4250589853036146689')
  assert.notEqual(String(JSON.parse(raw).deliveryId), '4250589853036146689')
})

test('兼容字符串 ID、空白和字段顺序', () => {
  assert.equal(
    rawJsonIntegerField('{ "title": "x", "deliveryId" : "4250589853036146689" }', 'deliveryId'),
    '4250589853036146689',
  )
  assert.equal(rawJsonIntegerField('{"businessId":8915,"deliveryId":42}', 'deliveryId'), '42')
})

test('非持久化消息和非数字 ID 不生成错误去重键', () => {
  assert.equal(rawJsonIntegerField('{"title":"即时消息"}', 'deliveryId'), null)
  assert.equal(rawJsonIntegerField('{"deliveryId":null}', 'deliveryId'), null)
  assert.equal(rawJsonIntegerField('{"deliveryId":"abc"}', 'deliveryId'), null)
})
