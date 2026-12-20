import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeStarted } from '../src/lib/started-shape.ts'

test('实例行转成桌面形状：当前环节带上任务名与轮次', () => {
  const page = normalizeStarted({
    items: [
      {
        id: '4251747735051960320',
        app_code: 'smw_test',
        process_key: 'leave-request',
        business_key: 'E2E-20261220-IR',
        status: 1,
        started_ms: 1797729000000,
        current_tasks: [
          { id: '4251747735215276032', name: '主管审批', state_id: 'manager_approval', status: 1, round_no: 2, assignee_id: '2' },
        ],
      },
    ],
    total: '1',
  })
  assert.equal(page.total, 1)
  assert.deepEqual(page.items[0], {
    id: '4251747735051960320',
    appCode: 'smw_test',
    processKey: 'leave-request',
    businessKey: 'E2E-20261220-IR',
    status: 1,
    startedMs: 1797729000000,
    updateMs: null,
    tasks: [
      { id: '4251747735215276032', name: '主管审批', stateId: 'manager_approval', status: 1, roundNo: 2, assigneeId: '2', dueMs: null },
    ],
  })
})

test('没有 current_tasks 的实例不编造环节，任务列表为空', () => {
  const page = normalizeStarted({ items: [{ id: '9', app_code: 'oa', process_key: 'x', status: 3 }] })
  assert.deepEqual(page.items[0].tasks, [])
  assert.equal(page.items[0].status, 3)
})

test('空页与缺字段都不炸：total 缺失时按行数', () => {
  assert.deepEqual(normalizeStarted(undefined), { items: [], total: 0 })
  assert.deepEqual(normalizeStarted({ items: [] }), { items: [], total: 0 })
  const page = normalizeStarted({ items: [{ id: '1', app_code: 'oa', process_key: 'x', status: '1' }] })
  assert.equal(page.total, 1)
  assert.equal(page.items[0].status, 1)
})
