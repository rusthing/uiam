/**
 * 系统设置的纯逻辑：分区、搜索索引、站点校验、权限位与分区记忆。
 *
 * 界面只在 `SettingsApp` 与各分区组件里，这里不引 React、不碰 localStorage、
 * 不读 `import.meta.env`，所以单测能直接跑，不必起浏览器。
 */

export type SettingsSectionId = 'general' | 'desktop' | 'site' | 'account' | 'diagnostics'

export interface SettingsSection {
  id: SettingsSectionId
  label: string
  /** 分区标题下的一句话，讲清这一区影响谁 */
  summary: string
}

/** 左栏顺序：日常用得最多的在前，全局配置居中，账号与诊断靠后 */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'general', label: '通用', summary: '外观与动效，只影响你自己和这台机器' },
  { id: 'desktop', label: '桌面', summary: '桌面布局、组件外观与个人快捷方式' },
  { id: 'site', label: '站点', summary: '站点的名称与图标，对登录页和所有用户生效' },
  { id: 'account', label: '账号', summary: '当前登录身份，资料与口令到个人中心维护' },
  { id: 'diagnostics', label: '诊断', summary: '应用目录、偏好存储与窗口，排障时看这里' },
]

export function sectionLabel(id: SettingsSectionId): string {
  return SETTINGS_SECTIONS.find((item) => item.id === id)?.label ?? id
}

export interface SettingsEntry {
  section: SettingsSectionId
  /** 对应界面元素的 `data-setting`，搜索命中后据此滚动与高亮 */
  target: string
  label: string
  desc?: string
  keywords?: string[]
}

/** 可搜索的字段级索引。新增设置项时同步补一条，否则搜不到。 */
export const SETTINGS_INDEX: SettingsEntry[] = [
  { section: 'general', target: 'general.theme', label: '浅色 / 深色', desc: '主题外观', keywords: ['theme', 'dark', 'light', '夜间'] },
  { section: 'general', target: 'general.effects', label: '流畅模式', desc: '关闭按帧付账的特效', keywords: ['动效', '动画', '性能', '特效'] },
  { section: 'desktop', target: 'desktop.layout', label: '编辑桌面', desc: '拖动组件、调整尺寸', keywords: ['布局', '组件', '摆放'] },
  { section: 'desktop', target: 'desktop.reset-layout', label: '恢复默认布局', desc: '清除个人布局', keywords: ['重置', '还原'] },
  { section: 'desktop', target: 'desktop.appearance', label: '组件外观', desc: '默认 / 透明 / 色调、调暗与玻璃', keywords: ['样式', '透明', '玻璃', 'glass', 'liquid'] },
  { section: 'desktop', target: 'desktop.shortcuts', label: '个人快捷方式', desc: '只对自己生效的桌面入口', keywords: ['快捷方式', '自定义应用', '链接'] },
  { section: 'site', target: 'site.title', label: '站点标题', desc: '显示在菜单栏与浏览器标签', keywords: ['名称', '标题'] },
  { section: 'site', target: 'site.icon', label: '站点图标', desc: '预设、上传或图片地址', keywords: ['logo', 'favicon', '图标'] },
  { section: 'account', target: 'account.identity', label: '当前身份', desc: '登录账号与角色', keywords: ['账号', '用户'] },
  { section: 'account', target: 'account.entries', label: '账号资料与口令', desc: '跳到个人中心', keywords: ['密码', '口令', '凭证', '权限'] },
  { section: 'diagnostics', target: 'diagnostics.directory', label: '应用目录', desc: '桌面应用的来源与重载', keywords: ['目录', '应用', '授权'] },
  { section: 'diagnostics', target: 'diagnostics.identity', label: '审计身份', desc: '写接口携带的用户 ID', keywords: ['operator', 'X-User-Id', '审计'] },
  { section: 'diagnostics', target: 'diagnostics.windows', label: '窗口', desc: '当前打开的窗口', keywords: ['窗口', '聚焦', '关闭'] },
]

/**
 * 搜索设置项：空格分词、全部命中才返回。
 *
 * 只做子串匹配，不引拼音库：设置项不到二十条，输入「图标」「glass」「口令」
 * 都能命中；上拼音会把一个轻量过滤变成需要维护词表的工程。
 */
export function searchSettings(query: string, index: SettingsEntry[] = SETTINGS_INDEX): SettingsEntry[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []
  return index.filter((entry) => {
    const haystack = [entry.label, entry.desc ?? '', sectionLabel(entry.section), ...(entry.keywords ?? [])]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}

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
export function siteDraftChanged(saved: { name: string; icon: string }, draft: { name: string; icon: string }): boolean {
  return saved.name.trim() !== draft.name.trim() || saved.icon.trim() !== draft.icon.trim()
}

export const SETTINGS_SECTION_KEY = 'uiam-settings-section'

export function parseSettingsSection(raw: unknown): SettingsSectionId {
  const value = typeof raw === 'string' ? raw.trim() : ''
  return SETTINGS_SECTIONS.some((item) => item.id === value) ? (value as SettingsSectionId) : 'general'
}

export function readSettingsSection(): SettingsSectionId {
  try {
    return parseSettingsSection(localStorage.getItem(SETTINGS_SECTION_KEY))
  } catch {
    return 'general'
  }
}

export function saveSettingsSection(id: SettingsSectionId): void {
  try {
    localStorage.setItem(SETTINGS_SECTION_KEY, id)
  } catch {
    // 隐私模式写不进去：下次打开回到通用分区，不影响本次使用
  }
}
