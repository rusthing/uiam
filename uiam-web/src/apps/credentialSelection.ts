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
