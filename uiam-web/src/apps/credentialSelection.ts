/** 个人凭证面板的选中应用与异步响应守卫。 */

export interface CredentialSelection {
  code: string
  appId?: string
  /** 选中项是否仍在当前授权目录中；消失后旧状态立即失效。 */
  available?: boolean
}

export interface CredentialStatusLike {
  appCode: string
  appId: string
}

/** 状态必须仍属于当前选中应用；目录行有 appId 时再核对主键。 */
export function credentialStatusMatchesSelection(
  selected: CredentialSelection | undefined,
  status: CredentialStatusLike | null | undefined,
): boolean {
  if (!selected || selected.available === false || !status) return false
  return (
    selected.code === status.appCode &&
    (!selected.appId || selected.appId === status.appId)
  )
}

export interface DirectoryCredentialRow {
  appId?: string
  code: string
  personalEnabled?: boolean | null
  personalConfigured?: boolean | null
}

/**
 * 只让“可见应用集合或个人凭证状态”变化触发 legacy 重查。
 * 同数量但 appId/code 替换、授权撤销和配置开关变化都必须可见；名称/排序变化不必重查。
 */
export function directoryCredentialSignature(rows: DirectoryCredentialRow[]): string {
  return rows
    .map((row) =>
      [
        row.code,
        row.appId ?? '',
        row.personalEnabled === true ? '1' : '0',
        row.personalConfigured === true ? '1' : '0',
      ].join(':'),
    )
    .sort()
    .join('|')
}

export interface LegacyCredentialLike {
  appId: string
  appCode: string
  enabled: boolean
}

/**
 * 已在当前目录可见且启用的凭证由主面板管理，不重复列入遗留区。
 * 新目录必须按 appId 匹配，避免同 code 换应用后误隐藏另一行的凭证；
 * 只有同一 code 的目录行也没有 appId（旧后端）时，才退化为 code 匹配。
 */
export function legacyCredentialsOutsideDirectory<T extends LegacyCredentialLike>(
  rows: T[],
  visibleApps: DirectoryCredentialRow[],
): T[] {
  const visibleAppIds = new Set(
    visibleApps.map((app) => app.appId).filter((id): id is string => Boolean(id)),
  )
  const codesWithAppIds = new Set(
    visibleApps.filter((app) => app.appId).map((app) => app.code),
  )
  const visibleCodes = new Set(visibleApps.map((app) => app.code))
  return rows.filter((row) => {
    if (!row.enabled) return true
    if (visibleAppIds.has(row.appId)) return false
    if (codesWithAppIds.has(row.appCode)) return true
    return !visibleCodes.has(row.appCode)
  })
}

/** 每次切换/重新读取都推进序号，旧请求晚到后不得落地。 */
export function createLatestRequestGuard() {
  let current = 0
  return {
    begin(): number {
      current += 1
      return current
    },
    isLatest(token: number): boolean {
      return token === current
    },
  }
}
