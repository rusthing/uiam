/**
 * 平台设置的纯逻辑：站点标题 / 图标的校验、权限位与草稿比较。
 *
 * 站点身份是**全局配置**，和「系统设置」里那些只影响本账号的偏好不是一回事：
 * 所以它独立成一个应用，入口只对有 `PUT:/uiam/site` 的人出现。这里不引 React、
 * 不读 `import.meta.env`，单测可直接跑。
 */

export const SITE_TITLE_MAX = 40

/** 站点标题校验：返回错误文案，`null` 表示可以保存 */
export function validateSiteTitle(raw: string): string | null {
  const value = raw.trim()
  if (!value) return '站点标题不能为空'
  if (Array.from(value).length > SITE_TITLE_MAX) return `站点标题不能超过 ${SITE_TITLE_MAX} 个字符`
  // 控制字符会破坏 title 与 favicon 的渲染，直接拒掉
  if (/[\u0000-\u001f\u007f]/.test(value)) return '站点标题不能包含控制字符'
  return null
}

export type SiteIconKind = 'preset' | 'upload' | 'remote' | 'path' | 'invalid'

/**
 * 站点图标值分三类：预设 id、OSS 预览路径、外部地址。
 *
 * `javascript:` / `data:` 这类协议一律判为非法——图标最终会进 `<img src>` 或
 * favicon，不能把任意字符串交给浏览器。
 */
export function classifySiteIcon(raw: string, presetIds: readonly string[]): SiteIconKind {
  const value = raw.trim()
  if (!value) return 'invalid'
  if (presetIds.includes(value)) return 'preset'
  if (
    value.startsWith('/oss/file/preview/') ||
    value.startsWith('/oss-rs-svr/oss/file/preview/') ||
    value.startsWith('/oss-svr/oss/file/preview/')
  ) {
    return 'upload'
  }
  if (/^https?:\/\//i.test(value)) return 'remote'
  if (value.startsWith('//')) return 'invalid'
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return 'invalid'
  if (value.startsWith('/')) return 'path'
  return 'invalid'
}

export function validateSiteIcon(raw: string, presetIds: readonly string[]): string | null {
  const value = raw.trim()
  if (!value) return '请选择预设图标、上传图片，或填写图片地址'
  if (classifySiteIcon(value, presetIds) === 'invalid') {
    return '图标地址无效：请用 http(s) 地址、以 / 开头的站内路径，或上传图片'
  }
  return null
}

/** 站点修改权的 URN，与 adm 权限点 `站点 → 修改` 对应 */
export const SITE_MODIFY_URN = 'PUT:/uiam/site'
export const SITE_QUERY_URN = 'GET:/uiam/site/public'

/**
 * 平台设置入口是否出现。
 *
 * `devFallback` 只在开发免登录、又没有应用目录时给本地开一扇门；生产一律看
 * 权限 URN。抽成纯函数是为了让「有权限才出现」这条规则能被单测直接盯住。
 */
export function platformEntryVisible(granted: boolean, devFallback: boolean): boolean {
  return granted || devFallback
}

export interface SiteCapability {
  /** 是否拿到了权限上下文；false 时按「可编辑」处理，由服务端兜底 */
  known: boolean
  canView: boolean
  canModify: boolean
}

/**
 * 从 `/adm/auth/me` 的 `permUrns` 判断站点权限。
 *
 * 拿不到权限（未登录、adm 不可达、旧版本没有该字段）时返回 `known: false`，
 * 界面保持可编辑——宁可让用户点保存时收到 403，也不要因为一次读取失败把
 * 有权限的人锁在门外的只读态里。
 */
export function siteCapabilityFromUrns(urns: readonly string[] | null | undefined): SiteCapability {
  if (!Array.isArray(urns)) return { known: false, canView: true, canModify: true }
  return { known: true, canView: true, canModify: urns.includes(SITE_MODIFY_URN) }
}

/** 草稿与已保存值是否不同（标题按 trim 后比较） */
export function siteDraftChanged(
  saved: { name: string; icon: string },
  draft: { name: string; icon: string },
): boolean {
  return saved.name.trim() !== draft.name.trim() || saved.icon.trim() !== draft.icon.trim()
}
