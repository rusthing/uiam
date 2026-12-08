/**
 * 特效开关（菜单栏右上角「流畅模式」）：一键关掉**按帧付账**的那几处效果。
 *
 * 为什么不是「一键关掉所有动画」：桌面上真正吃帧率的从来不是动画的条数，
 * 而是两件事——有没有东西每一帧都在重画，以及每次重画要重算多大面积、多贵的
 * 东西。八个组件的入场缩放是合成层动画，几乎不要钱；而一条 SVG 虚线的
 * `stroke-dashoffset` 会让整块图区重绘，三层百像素阴影跟着 `width/height`
 * 过渡时每帧都要重新布局。按「动画条数」关，会把便宜的和昂贵的混在一起关掉，
 * 界面看起来像坏了，帧率却省不下多少。
 *
 * 所以这里只收「按帧 / 按大面积付账」的几项（具体清单在 index.css 末尾的
 * 「流畅模式」一节，主题切换那一项在 lib/theme.ts 里判断）。淡入淡出、hover
 * 过渡、小范围 pop-in 一律保留。
 *
 * 开关状态写在 `<html data-fx>` 上，CSS 统一用 `html[data-fx='lite']` 收口：
 * 组件不需要知道这个开关存在，也就不会出现「某处忘了同步」。
 *
 * 只落 localStorage，不进 preferences 的远端白名单：这是「这台机器的显卡行不行」
 * 的开关，不是账号偏好——换一台快机器就该自动回到完整效果。
 */

export type EffectLevel = 'full' | 'lite'

const STORAGE_KEY = 'uiam-effects'

/** 已经应用到 DOM 的档位 */
let applied: EffectLevel = 'full'

const listeners = new Set<() => void>()

/** 供 `useSyncExternalStore` 使用：订阅档位变化 */
export function subscribeEffects(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function currentEffects(): EffectLevel {
  return applied
}

function persist(level: EffectLevel) {
  try {
    localStorage.setItem(STORAGE_KEY, level)
  } catch {
    // 隐私模式下写不进去：本页仍然生效，下次打开回到默认档
  }
}

function commit(level: EffectLevel) {
  document.documentElement.dataset.fx = level
  applied = level
  persist(level)
  listeners.forEach((listener) => listener())
}

/**
 * 初始化：把模块状态与 DOM 对齐。
 *
 * 由 main.tsx 在首次 `render` 之前调用——CSS 是 `<html>` 上取属性的，早于任何
 * 元素挂载，所以首次打开不会先演一遍完整动画再跳成无动画（index.html 里的
 * 内联脚本因此不需要管这一项）。
 */
export function initEffects(): EffectLevel {
  let level: EffectLevel = 'full'
  try {
    if (localStorage.getItem(STORAGE_KEY) === 'lite') level = 'lite'
  } catch {
    // 读不到就是默认档
  }
  applied = level
  document.documentElement.dataset.fx = level
  return level
}

export function setEffects(level: EffectLevel) {
  if (level !== applied) commit(level)
}

/** 点一下切档，返回切换后的档位（调用方据此决定提示文案） */
export function toggleEffects(): EffectLevel {
  const next: EffectLevel = applied === 'lite' ? 'full' : 'lite'
  commit(next)
  return next
}
