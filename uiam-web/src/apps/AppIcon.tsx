/**
 * 应用图标 · 光轴节点（24×24 视框 / 2px 描边 / currentColor 上色）
 *
 * 字形由 deliverables/app-icons-redesign-20261217/build_icons.py 生成，与站点 favicon
 * 同一份单一真源。图标随 uiam 的 light / dark 两套主题换极：
 *   浅色：浅染底 surface + 同色相压暗的深墨字形 ink（与底对比 ≥ 4.7）
 *   深色：深染底 surfaceDark + 亮主色字形 accent
 * `APP_TONE` 是内置应用（含 uiam 外壳）的四个色值；目录新应用与自定义快捷方式只有
 * 一个亮主色，走 `toneOf(accent)` 现算同一套极性，不在这里补画字形。
 */
import type { CSSProperties, SVGProps } from 'react'

export interface TileTone {
  /** 深色主题的前景：原主色（亮） */
  accent: string
  /** 浅色主题的前景：同色相压暗到对比达标 */
  ink: string
  /** 浅色主题磁贴底：主色混入纸白 */
  surface: string
  /** 深色主题磁贴底：主色混入夜墨 */
  surfaceDark: string
}

/** 内置应用（18）+ 外壳 uiam 的两套极性色值；与 manifest.json 同源生成 */
export const APP_TONE: Record<string, TileTone> = {
  adm: { accent: '#9A8CFF', ink: '#5C47F1', surface: '#E7E6FC', surfaceDark: '#2D2E50' },
  jobx: { accent: '#3AD39F', ink: '#1A7657', surface: '#D7F2EB', surfaceDark: '#1A3D3D' },
  msg: { accent: '#58B6FF', ink: '#0D6AB3', surface: '#DCEDFC', surfaceDark: '#203750' },
  alarm: { accent: '#FF8A5C', ink: '#B63D0E', surface: '#F8E5E0', surfaceDark: '#412E2F' },
  dbz: { accent: '#B78CFA', ink: '#7E36F0', surface: '#ECE6FB', surfaceDark: '#332E4F' },
  dtw: { accent: '#3EE0D0', ink: '#13766D', surface: '#D8F4F4', surfaceDark: '#1B3F46' },
  syn: { accent: '#FBBF24', ink: '#87640A', surface: '#F8EED6', surfaceDark: '#413924' },
  dcc: { accent: '#35CFE6', ink: '#107281', surface: '#D6F1F7', surfaceDark: '#193C4B' },
  ieh: { accent: '#BFD65A', ink: '#62711C', surface: '#EDF2E0', surfaceDark: '#353D2F' },
  oss: { accent: '#6E9BFF', ink: '#1457ED', surface: '#E0E8FC', surfaceDark: '#243150' },
  pong: { accent: '#FF7FA8', ink: '#C90F4B', surface: '#F8E3ED', surfaceDark: '#412C3E' },
  smw: { accent: '#DE8CF2', ink: '#AA17CD', surface: '#F3E6F9', surfaceDark: '#3B2E4D' },
  profile: { accent: '#DCE3EE', ink: '#4E6DA0', surface: '#F2F4F9', surfaceDark: '#3A404C' },
  gateway: { accent: '#DCE3EE', ink: '#4E6DA0', surface: '#F2F4F9', surfaceDark: '#3A404C' },
  api: { accent: '#DCE3EE', ink: '#4E6DA0', surface: '#F2F4F9', surfaceDark: '#3A404C' },
  settings: { accent: '#DCE3EE', ink: '#4E6DA0', surface: '#F2F4F9', surfaceDark: '#3A404C' },
  life: { accent: '#DCE3EE', ink: '#4E6DA0', surface: '#F2F4F9', surfaceDark: '#3A404C' },
  about: { accent: '#DCE3EE', ink: '#4E6DA0', surface: '#F2F4F9', surfaceDark: '#3A404C' },
  'admin-web': { accent: '#AEB8C9', ink: '#596986', surface: '#EBEDF2', surfaceDark: '#313745' },
  uiam: { accent: '#DCE3EE', ink: '#4E6DA0', surface: '#F2F4F9', surfaceDark: '#3A404C' },
}

export const APP_ACCENT: Record<string, string> = Object.fromEntries(
  Object.entries(APP_TONE).map(([id, tone]) => [id, tone.accent]),
)

/** 系统动作（启动台 / 回到桌面）与纸白面板同一副极性 */
export const PAPER_TONE = APP_TONE.gateway

const LIGHT_BASE = '#F7F8FB'
const DARK_BASE = '#121724'
const LIGHT_TINT = 0.17
const DARK_TINT = 0.2
const INK_TARGET = 4.7
const HEX_RE = /^#[0-9a-f]{6}$/i

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function rgbToHex(r: number, g: number, b: number): string {
  const ch = [r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255))
  return `#${ch.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase()
}

function mixHex(a: string, b: string, t: number): string {
  const A = hexToRgb(a)
  const B = hexToRgb(b)
  return rgbToHex(
    A[0] * (1 - t) + B[0] * t,
    A[1] * (1 - t) + B[1] * t,
    A[2] * (1 - t) + B[2] * t,
  )
}

function luminance(hex: string): number {
  const lin = hexToRgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function rgbToHls(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return [0, l, 0]
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return [h / 6, l, s]
}

function hlsToRgb(h: number, l: number, s: number): [number, number, number] {
  if (s === 0) return [l, l, l]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue = (t: number): number => {
    let x = t
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  return [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)]
}

/** 与 build_icons.py 同一算法：HLS 保色相、S 上限 0.86，二分 L 到与浅染底对比达标 */
function inkFor(accent: string, surface: string): string {
  const [r, g, b] = hexToRgb(accent)
  const [h, l, rawS] = rgbToHls(r, g, b)
  const s = Math.min(rawS, 0.86)
  let lo = 0
  let hi = l
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2
    const [rr, gg, bb] = hlsToRgb(h, mid, s)
    if (contrast(rgbToHex(rr, gg, bb), surface) >= INK_TARGET) lo = mid
    else hi = mid
  }
  const [rr, gg, bb] = hlsToRgb(h, lo, s)
  return rgbToHex(rr, gg, bb)
}

/** 任意亮主色 → 四个色值；自定义颜色与目录新应用用，内置应用直接查 APP_TONE */
export function toneOf(accent: string): TileTone {
  if (!HEX_RE.test(accent)) return PAPER_TONE
  const surface = mixHex(LIGHT_BASE, accent, LIGHT_TINT)
  return {
    accent,
    ink: inkFor(accent, surface),
    surface,
    surfaceDark: mixHex(DARK_BASE, accent, DARK_TINT),
  }
}

/** 磁贴四枚 CSS 变量，交给 index.css 按 data-theme 取用 */
export function tileVars(tone: TileTone): CSSProperties {
  return {
    '--tile-accent': tone.accent,
    '--tile-ink': tone.ink,
    '--tile-surface': tone.surface,
    '--tile-surface-dark': tone.surfaceDark,
  } as CSSProperties
}

function Glyph({ children, ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  )
}


export function AppIcon({ id }: { id: string }) {
  switch (id) {
    case 'adm':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M12 3.2 19 6v5.3c0 4.5-2.9 7.9-7 9.2-4.1-1.3-7-4.7-7-9.2V6Z"/></g><g fill="currentColor"><circle cx="12" cy="11.1" r="2.2"/></g>
        </Glyph>
      )
    case 'jobx':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M12 3.8a8.2 8.2 0 1 0 0 16.4 8.2 8.2 0 0 0 0-16.4Z"/><path d="M12 7.4V12l3.4 2.1"/></g><g fill="currentColor"><circle cx="12" cy="12" r="2.2"/></g>
        </Glyph>
      )
    case 'msg':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M6.4 5h11.2a3 3 0 0 1 3 3v6.2a3 3 0 0 1-3 3H11l-4.6 3.4v-3.4a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z"/></g><g fill="currentColor"><circle cx="12" cy="11.1" r="2.4"/></g>
        </Glyph>
      )
    case 'alarm':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M8.2 8.2a5.4 5.4 0 0 0 0 7.6"/><path d="M5.4 5.4a9.2 9.2 0 0 0 0 13.2"/><path d="M15.8 8.2a5.4 5.4 0 0 1 0 7.6"/><path d="M18.6 5.4a9.2 9.2 0 0 1 0 13.2"/></g><g fill="currentColor"><circle cx="12" cy="12" r="2.6"/></g>
        </Glyph>
      )
    case 'dbz':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M10 3.9c-3.2 0-5.8 1-5.8 2.3v11.5c0 1.3 2.6 2.3 5.8 2.3s5.8-1 5.8-2.3V6.2c0-1.3-2.6-2.3-5.8-2.3Z"/><path d="M4.2 6.2c0 1.3 2.6 2.3 5.8 2.3s5.8-1 5.8-2.3"/><path d="M4.2 12c0 1.3 2.6 2.3 5.8 2.3s5.8-1 5.8-2.3"/><path d="M15.5 6.3 17.1 5.9"/></g><g fill="currentColor"><circle cx="19.2" cy="5.3" r="2.3"/></g>
        </Glyph>
      )
    case 'dtw':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M12 21.4C8.4 17.6 5 13.9 5 10.2a7 7 0 0 1 14 0c0 3.7-3.4 7.4-7 11.2Z"/></g><g fill="currentColor"><circle cx="12" cy="10.2" r="2.4"/></g>
        </Glyph>
      )
    case 'syn':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M5.24 10.19A7 7 0 0 1 18.76 10.19"/><path d="M18.76 13.81A7 7 0 0 1 5.24 13.81"/><path d="M19.78 7.43 18.76 10.19 16.5 8.31"/><path d="M4.22 16.57 5.24 13.81 7.5 15.69"/></g><g fill="currentColor"><circle cx="12" cy="12" r="2.2"/></g>
        </Glyph>
      )
    case 'dcc':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M10.4 4.2a6.2 6.2 0 1 0 0 12.4 6.2 6.2 0 0 0 0-12.4Z"/><path d="M15.1 15.1 20.4 20.4"/></g><g fill="currentColor"><circle cx="10.4" cy="10.4" r="2.2"/></g>
        </Glyph>
      )
    case 'ieh':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M4 8.6h15.4"/><path d="M16.6 5.8 19.4 8.6l-2.8 2.8"/><path d="M20 15.4H4.6"/><path d="M7.4 12.6 4.6 15.4l2.8 2.8"/></g><g fill="currentColor"><circle cx="12" cy="12" r="2.0"/></g>
        </Glyph>
      )
    case 'oss':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M12 3.4 20 8v8l-8 4.6L4 16V8Z"/><path d="M4 8l8 4.6L20 8"/><path d="M12 12.6v8"/></g><g fill="currentColor"><circle cx="12" cy="12.6" r="2.2"/></g>
        </Glyph>
      )
    case 'pong':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h3.8l2.6-6.2 3.4 12.4L15 12h2.4"/></g><g fill="currentColor"><circle cx="19.6" cy="12" r="2.2"/></g>
        </Glyph>
      )
    case 'smw':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M5.8 17.4a2.6 2.6 0 1 0 0 .01Z"/><path d="M8.4 16c4.2-2.2 4.4-6 7.4-8"/><path d="M13 8.8l2.8-.8-.4 2.9"/></g><g fill="currentColor"><circle cx="18.4" cy="6.9" r="2.5"/></g>
        </Glyph>
      )
    case 'profile':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8.2" r="3.4"/><path d="M5 20a7 7 0 0 1 14 0"/></g><g fill="currentColor"><circle cx="12" cy="8.2" r="2"/></g>
        </Glyph>
      )
    case 'gateway':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 12h7.1"/><path d="M10.6 12c3.4 0 3.2-5.6 6.8-5.6h3.1"/><path d="M10.6 12c3.4 0 3.2 5.6 6.8 5.6h3.1"/></g><g fill="currentColor"><circle cx="10.6" cy="12" r="2.3"/></g>
        </Glyph>
      )
    case 'api':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M9.6 4.4h-.8c-1.2 0-1.8.8-1.8 2v3c0 1.3-.8 2.1-2.2 2.6 1.4.5 2.2 1.3 2.2 2.6v3c0 1.2.6 2 1.8 2h.8"/><path d="M14.4 4.4h.8c1.2 0 1.8.8 1.8 2v3c0 1.3.8 2.1 2.2 2.6-1.4.5-2.2 1.3-2.2 2.6v3c0 1.2-.6 2-1.8 2h-.8"/></g><g fill="currentColor"><circle cx="12" cy="12" r="2.2"/></g>
        </Glyph>
      )
    case 'settings':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M3.6 7h16.8"/><path d="M3.6 12h16.8"/><path d="M3.6 17h16.8"/></g><g fill="currentColor"><circle cx="8.2" cy="7" r="2.3"/><circle cx="15.8" cy="12" r="2.3"/><circle cx="10.8" cy="17" r="2.3"/></g>
        </Glyph>
      )
    case 'life':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M3.6 19.2h16.8"/><path d="M12 7.4V4.8"/><path d="M6.6 9.2 4.9 7.5"/><path d="M17.4 9.2l1.7-1.7"/></g><g fill="currentColor"><circle cx="12" cy="13.2" r="3.2"/></g>
        </Glyph>
      )
    case 'about':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M12 3.8a8.2 8.2 0 1 0 0 16.4 8.2 8.2 0 0 0 0-16.4Z"/><path d="M12 11.4v5"/></g><g fill="currentColor"><circle cx="12" cy="7.8" r="1.9"/></g>
        </Glyph>
      )
    case 'admin-web':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M4.4 20.4V6.2L12 3.2l7.6 3v14.2Z"/><path d="M9.8 20.4v-5.2h4.4v5.2"/><path d="M3 20.4h18"/></g><g fill="currentColor"><circle cx="12" cy="9.2" r="1.9"/></g>
        </Glyph>
      )
    default:
      return (
        <Glyph>
          <rect x="4" y="4" width="16" height="16" rx="3" />
        </Glyph>
      )
  }
}
