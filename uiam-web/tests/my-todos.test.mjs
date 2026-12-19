import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeCounts, normalizeItems } from '../src/lib/todo-shape.ts'
import { todoDue } from '../src/lib/todo-due.ts'

test('角标按应用分组，缺应用编码的分组丢弃', () => {
  const counts = normalizeCounts({
    apps: [
      { app_code: 'oa', pending: '3', claimed: 1 },
      { app_code: '', pending: 9, claimed: 9 },
    ],
    total: { pending: 3, claimed: 1 },
  })
  assert.deepEqual(counts.counts, [{ appCode: 'oa', pending: 3, claimed: 1 }])
  assert.equal(counts.pending, 3)
  assert.equal(counts.claimed, 1)
})

test('接口没给 total 时不把 undefined 变成 NaN', () => {
  const counts = normalizeCounts({ apps: [] })
  assert.equal(counts.pending, 0)
  assert.equal(counts.claimed, 0)
  assert.deepEqual(counts.counts, [])
})

test('明细行缺 id 或应用域直接丢掉，其余字段转成桌面能直接用的形状', () => {
  const items = normalizeItems({
    items: [
      {
        id: '31', instance_id: '77', app_code: 'oa', process_key: 'leave-request',
        business_key: 'leave-2026-0001', task_definition_id: 'manager_approval_task',
        task_name: '主管审批', status: 2, due_ms: 1000,
      },
      { id: '', app_code: 'oa', task_name: '脏数据' },
      { id: '32', app_code: '', task_name: '没应用域' },
    ],
  })
  assert.equal(items.length, 1)
  assert.deepEqual(items[0], {
    id: '31', instanceId: '77', appCode: 'oa', processKey: 'leave-request',
    businessKey: 'leave-2026-0001', taskDefinitionId: 'manager_approval_task',
    taskName: '主管审批', status: 2, dueMs: 1000, claimedMs: undefined,
  })
})

test('任务没有名称时退回任务定义 ID，不显示空白行', () => {
  const items = normalizeItems({
    items: [{ id: '1', app_code: 'oa', task_definition_id: 'finance_check' }],
  })
  assert.equal(items[0].taskName, 'finance_check')
})

test('截止提示按自然日给出逾期 / 剩余，不显示时间戳', () => {
  const now = Date.UTC(2026, 0, 10, 4)
  assert.equal(todoDue(undefined, now), null)
  assert.deepEqual(todoDue(now + 2 * 3_600_000, now), { text: '今天到期', late: false })
  assert.deepEqual(todoDue(now - 2 * 3_600_000, now), { text: '今天已到期', late: true })
  assert.deepEqual(todoDue(now + 3 * 86_400_000, now), { text: '剩余 3 天', late: false })
  assert.deepEqual(todoDue(now - 3 * 86_400_000, now), { text: '逾期 3 天', late: true })
})
