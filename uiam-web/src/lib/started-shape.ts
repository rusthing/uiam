/**
 * 「我发起的」接口形状归一化：纯函数，不碰网络与会话，便于单测。
 *
 * 接口把实例行和它当前在办的任务放在一起（`current_tasks`），这里只做形状收敛：
 * 缺字段不编造、数字字符串转数字、缺任务就是空数组——卡片会显示实例状态，
 * 而不是猜一个环节出来。
 */

/** 实例上正在办的任务：一条实例可能有多个并行环节。 */
export interface StartedTask {
  id: string
  name: string
  stateId: string
  status: number
  roundNo: number
  assigneeId?: string
  dueMs?: number | null
}

export interface StartedItem {
  id: string
  appCode: string
  processKey: string
  businessKey?: string | null
  /** 实例状态沿用 smw 口径：1 运行中 / 2 挂起 / 3 完成 / 4 失败 / 5 取消 / 6 终止 / 7 卡住 */
  status: number
  startedMs?: number | null
  updateMs?: number | null
  tasks: StartedTask[]
}

export interface StartedState {
  items: StartedItem[]
  total: number
  loading: boolean
  refreshing: boolean
  loaded: boolean
  error: string | null
  available: boolean
}

export const EMPTY_STARTED_STATE: StartedState = {
  items: [],
  total: 0,
  loading: true,
  refreshing: false,
  loaded: false,
  error: null,
  available: true,
}

export interface PageRx {
  items?: Array<Record<string, unknown>>
  total?: number | string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value)
}

function num(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 实例行 → 卡片项；`current_tasks` 缺失时退化为空数组，不猜环节。 */
export function normalizeStarted(page: PageRx | undefined): { items: StartedItem[]; total: number } {
  const rows = Array.isArray(page?.items) ? page!.items! : []
  const items = rows.map((row) => {
    const tasks = Array.isArray(row.current_tasks)
      ? (row.current_tasks as Array<Record<string, unknown>>)
      : []
    return {
      id: text(row.id),
      appCode: text(row.app_code),
      processKey: text(row.process_key),
      businessKey: row.business_key == null ? null : text(row.business_key),
      status: num(row.status),
      startedMs: row.started_ms == null ? null : num(row.started_ms),
      updateMs: row.update_ms == null ? null : num(row.update_ms),
      tasks: tasks.map((task) => ({
        id: text(task.id),
        name: text(task.name),
        stateId: text(task.state_id),
        status: num(task.status),
        roundNo: num(task.round_no),
        assigneeId: task.assignee_id == null ? undefined : text(task.assignee_id),
        dueMs: task.due_ms == null ? null : num(task.due_ms),
      })),
    }
  })
  return { items, total: Number(page?.total ?? items.length) || 0 }
}
