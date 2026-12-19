/**
 * 系统设置的纯逻辑：分区、搜索索引与分区记忆。
 *
 * 这里只放**只影响本账号**的设置项；站点身份已独立到 `apps/platform`。
 * 界面只在 `SettingsApp` 与各分区组件里，这里不引 React、不碰 localStorage，
 * 所以单测能直接跑，不必起浏览器。
 */

export type SettingsSectionId = 'general' | 'desktop' | 'account' | 'diagnostics'

export interface SettingsSection {
  id: SettingsSectionId
  label: string
  /** 分区标题下的一句话，讲清这一区影响谁 */
  summary: string
}

/** 左栏顺序：日常用得最多的在前，账号与诊断靠后 */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'general', label: '通用', summary: '外观与动效，只影响你自己和这台机器' },
  { id: 'desktop', label: '桌面', summary: '桌面布局、组件外观与个人快捷方式' },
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
  { section: 'account', target: 'account.identity', label: '当前身份', desc: '登录账号与角色', keywords: ['账号', '用户'] },
  { section: 'account', target: 'account.entries', label: '账号资料与口令', desc: '跳到个人中心', keywords: ['密码', '口令', '凭证', '权限'] },
  { section: 'diagnostics', target: 'diagnostics.directory', label: '应用目录', desc: '桌面应用的来源与重载', keywords: ['目录', '应用', '授权'] },
  { section: 'diagnostics', target: 'diagnostics.identity', label: '审计身份', desc: '写接口携带的用户 ID', keywords: ['operator', 'X-User-Id', '审计'] },
  { section: 'diagnostics', target: 'diagnostics.windows', label: '窗口', desc: '当前打开的窗口', keywords: ['窗口', '聚焦', '关闭'] },
]

/**
 * 搜索设置项：空格分词、全部命中才返回。
 *
 * 只做子串匹配，不引拼音库：设置项不到二十条，输入「组件」「glass」「口令」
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
