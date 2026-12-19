/** smw 收件箱接口结果的形状与归一化：纯函数，不碰网络、不碰 React，可直接单测。 */

/** 待签收=还没人认领；已签收=我已经认领但还没办。 */
export interface TodoCount {
  appCode: string
  pending: number
  claimed: number
}

export interface TodoItem {
  id: string
  instanceId: string
  appCode: string
  processKey: string
  businessKey?: string
  taskDefinitionId: string
  taskName: string
  status: number
  dueMs?: number
  claimedMs?: number
}

export interface CountsRx {
  apps?: Array<{ app_code?: string; pending?: number; claimed?: number }>
  total?: { pending?: number; claimed?: number }
}

export interface PageRx {
  items?: Array<Record<string, unknown>>
}

/** 把接口的 snake_case 计数整理成角标结构；空编码的应用不计入，避免出现无名分组 */
export function normalizeCounts(rx: CountsRx | undefined): TodoCounts {
  const counts = (rx?.apps ?? [])
    .map((app) => ({
      appCode: String(app.app_code ?? ''),
      pending: Number(app.pending ?? 0),
      claimed: Number(app.claimed ?? 0),
    }))
    .filter((app) => app.appCode)
  return {
    counts,
    pending: Number(rx?.total?.pending ?? 0),
    claimed: Number(rx?.total?.claimed ?? 0),
  }
}

/** 明细行只保留桌面用得到的字段：缺 id 或应用域的脏行直接丢掉，不让它占一行 */
export function normalizeItems(rx: PageRx | undefined): TodoItem[] {
  return (rx?.items ?? []).map((raw) => ({
    id: String(raw.id ?? ''),
    instanceId: String(raw.instance_id ?? ''),
    appCode: String(raw.app_code ?? ''),
    processKey: String(raw.process_key ?? ''),
    businessKey: raw.business_key ? String(raw.business_key) : undefined,
    taskDefinitionId: String(raw.task_definition_id ?? ''),
    taskName: String(raw.task_name ?? raw.task_definition_id ?? '待办'),
    status: Number(raw.status ?? 1),
    dueMs: raw.due_ms ? Number(raw.due_ms) : undefined,
    claimedMs: raw.claimed_ms ? Number(raw.claimed_ms) : undefined,
  })).filter((item) => item.id && item.appCode)
}


export interface TodoCounts {
  counts: TodoCount[]
  pending: number
  claimed: number
}
