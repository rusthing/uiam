/** 个人凭证写入协议：基线缺失与合法的 0/0 必须区分。 */

export interface CredentialBaseline {
  id: string
  version: string
}

export interface PersonalBaselineStatus {
  personalCredentialId?: string | null
  personalCredentialVersion?: string | null
}

/**
 * 0/0 是“尚未创建行”的合法基线，但字段缺失代表旧 adm；二者不能混同。
 * 缺失时返回 null，调用方必须阻止写入并提示升级/刷新。
 */
export function personalBaselineFromStatus(
  status: PersonalBaselineStatus | null | undefined,
): CredentialBaseline | null {
  const id = status?.personalCredentialId
  const version = status?.personalCredentialVersion
  if (
    id === undefined ||
    id === null ||
    id === '' ||
    version === undefined ||
    version === null ||
    version === ''
  ) {
    return null
  }
  return { id: String(id), version: String(version) }
}

/**
 * 新前端只能调用独立版本化写入路径。旧 adm 不注册该路径，
 * 滚动发布或回滚落到旧副本时会 404/405，而不是忽略基线后写入。
 */
export function personalCredentialWritePath(appId: string): string {
  return `/adm/my/app-access/${encodeURIComponent(appId)}/credential`
}
