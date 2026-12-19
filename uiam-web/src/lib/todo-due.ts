/**
 * 待办的截止提示：桌面只显示“还剩几天 / 逾期几天”，不显示时间戳。
 *
 * 按自然日算，同一天内不管是上午还是晚上都算“今天到期”——运维看这一栏是判断
 * 要不要现在处理，不是核对精确时刻。
 */
export interface TodoDue {
  text: string
  late: boolean
}

const DAY_MS = 86_400_000

export function todoDue(dueMs: number | undefined, nowMs: number = Date.now()): TodoDue | null {
  if (!dueMs) return null
  const delta = dueMs - nowMs
  if (delta === 0) return { text: '今天到期', late: false }
  const days = Math.floor(Math.abs(delta) / DAY_MS)
  if (days === 0) return { text: delta < 0 ? '今天已到期' : '今天到期', late: delta < 0 }
  return delta < 0 ? { text: `逾期 ${days} 天`, late: true } : { text: `剩余 ${days} 天`, late: false }
}
