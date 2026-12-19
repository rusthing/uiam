import test from 'node:test'
import assert from 'node:assert/strict'
import {
  flattenSchema,
  jsonContentSchema,
  refName,
  renderType,
  resolve,
} from '../src/apps/apiSchema.ts'

const schemas = {
  RoUserVo: {
    type: 'object',
    properties: {
      code: { type: 'integer', format: 'int32' },
      detail: { $ref: '#/components/schemas/UserVo' },
    },
    required: ['code'],
  },
  UserVo: {
    type: 'object',
    properties: {
      name: { type: 'string', description: '姓名' },
      status: { type: 'string', enum: ['on', 'off'] },
      org: { $ref: '#/components/schemas/OrgVo' },
      roles: { type: 'array', items: { $ref: '#/components/schemas/OrgVo' } },
      extra: { type: 'object', additionalProperties: true },
    },
    required: ['name'],
  },
  OrgVo: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      label: { type: 'string', nullable: true },
    },
  },
  NullableRef: {
    allOf: [{ $ref: '#/components/schemas/OrgVo' }],
    nullable: true,
  },
}

test('refName 只认本文档 schema 引用', () => {
  assert.equal(refName('#/components/schemas/UserVo'), 'UserVo')
  assert.equal(refName('#/components/parameters/Page'), null)
  assert.equal(refName('UserVo'), null)
  assert.equal(refName(undefined), null)
})

test('resolve 展开引用并可合并 allOf', () => {
  const direct = resolve({ $ref: '#/components/schemas/UserVo' }, schemas)
  assert.equal(direct?.__ref, 'UserVo')
  assert.ok(direct?.properties)

  const merged = resolve({ $ref: '#/components/schemas/NullableRef' }, schemas)
  const properties = merged?.properties
  assert.ok(properties.id, 'allOf 里的字段要合并进来')
  assert.equal(merged?.nullable, true)
})

test('renderType 处理数组、枚举、可空与联合', () => {
  assert.equal(renderType({ type: 'array', items: { type: 'string' } }, {}), 'array<string>')
  assert.equal(
    renderType({ type: 'array', items: { $ref: '#/components/schemas/OrgVo' } }, schemas),
    'array<OrgVo>',
  )
  assert.equal(renderType({ type: 'string', enum: ['a', 'b'] }, {}), 'enum(2)')
  assert.equal(renderType({ type: 'string', nullable: true }, {}), 'string?')
  assert.equal(
    renderType({ oneOf: [{ $ref: '#/components/schemas/OrgVo' }, { type: 'string' }] }, schemas),
    'OrgVo | string',
  )
  assert.equal(renderType(null, {}), '—')
})

test('flattenSchema 按层展开字段并标必填', () => {
  const summary = flattenSchema({ $ref: '#/components/schemas/UserVo' }, schemas, 1)
  assert.equal(summary.name, 'UserVo')
  const byName = new Map(summary.rows.map((row) => [row.name, row]))

  assert.equal(byName.get('name')?.required, true)
  assert.equal(byName.get('name')?.description, '姓名')
  assert.equal(byName.get('org')?.type, 'OrgVo')
  assert.equal(byName.get('roles')?.type, 'array<OrgVo>')
  assert.equal(byName.get('status')?.description, '可选值："on" / "off"')

  assert.ok(byName.get('org.id'), '第 1 层要展开到 org.id')
  assert.equal(byName.get('org.id')?.depth, 1)
  assert.equal(byName.get('extra')?.description, undefined)
})

test('flattenSchema 到层数上限就停', () => {
  const summary = flattenSchema({ $ref: '#/components/schemas/RoUserVo' }, schemas, 0)
  const names = summary.rows.map((row) => row.name)
  assert.deepEqual(names, ['code', 'detail'])
  assert.equal(summary.rows[1].type, 'UserVo')
})

test('flattenSchema 对付空对象与标量', () => {
  const free = flattenSchema({ type: 'object' }, {})
  assert.equal(free.rows.length, 0)
  assert.equal(free.note, '自由结构（未声明字段）')

  const scalar = flattenSchema({ type: 'string' }, {})
  assert.equal(scalar.note, '标量：string')

  assert.equal(flattenSchema(undefined, {}).note, '没有 schema')
})

test('jsonContentSchema 优先 application/json', () => {
  const schema = jsonContentSchema({
    'text/plain': { schema: { type: 'string' } },
    'application/json': { schema: { $ref: '#/components/schemas/UserVo' } },
  })
  assert.equal(refName(schema?.$ref), 'UserVo')

  const fallback = jsonContentSchema({ 'application/octet-stream': { schema: { type: 'string' } } })
  assert.equal(fallback?.type, 'string')

  assert.equal(jsonContentSchema(undefined), null)
})
