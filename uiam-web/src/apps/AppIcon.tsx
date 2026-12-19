/**
 * 应用图标 · 宝石磁贴（24×24 视框 / 实心字形 / 白字透孔）
 *
 * 一套图标只做一件事：在壁纸上认得出是谁。所以
 *   1. 磁贴自带材质——同色相的三段渐变 + 顶部柔光 + 内侧高光。它不随主题换极：
 *      换极的是外壳（Dock 底板、运行点、激活环），应用本体在亮暗两态下始终是同颜色，
 *      像真桌面上的应用图标一样，不会因为切了主题就认不出来；
 *   2. 字形用实心块面而不是线条——50px 的 Dock 里线条会糊成一片，块面才有重量；
 *   3. 字形只有两档：白色主体 + 半透明暗孔（`HOLE`）。孔洞透出磁贴底色，比再叠一层
 *      白更安静，也顺带把整套字形的字重统一了。
 *
 * `APP_TONE` 是内置应用的策展色：色相沿色轮分给每个应用，亮度 / 彩度取同一档，
 * 所以十几个应用摆在一起不互相抢，也不会出现一屏同色。目录新应用与自定义快捷方式
 * 只有一个自选色，走 `toneOf()` 现算同一套明暗。
 */
import type { CSSProperties, ReactNode } from 'react'

/** 字形里的「挖空」色：磁贴底永远是深色宝石，挖空统一用一层暗色即可 */
const HOLE = 'rgba(9, 11, 18, 0.34)'

export interface TileTone {
  /** 磁贴顶部（最亮） */
  top: string
  /** 磁贴中部：这个应用的身份色 */
  mid: string
  /** 磁贴底部（最暗） */
  bottom: string
}

/** 内置应用的策展色；`paper` 留给系统动作（启动台 / 回到桌面）与窗口标题小图标 */
export const APP_TONE: Record<string, TileTone> = {
  msg: { top: '#5A9FE3', mid: '#3284D0', bottom: '#005FA7' },
  alarm: { top: '#DE6F66', mid: '#C94D47', bottom: '#9F2626' },
  dbz: { top: '#A687DA', mid: '#8E6AC7', bottom: '#6B479E' },
  syn: { top: '#D6A253', mid: '#BF851E', bottom: '#986200' },
  adm: { top: '#8E8FE4', mid: '#7473D1', bottom: '#5450A8' },
  'admin-web': { top: '#7992A0', mid: '#5D7988', bottom: '#3C5765' },
  dtw: { top: '#3FAF9A', mid: '#009780', bottom: '#00725E' },
  dcc: { top: '#47B2BA', mid: '#0099A2', bottom: '#00747D' },
  ieh: { top: '#88AE60', mid: '#6C9539', bottom: '#4A710F' },
  jobx: { top: '#57AF7C', mid: '#29975E', bottom: '#00723D' },
  oss: { top: '#2FA9CC', mid: '#0090B7', bottom: '#006B90' },
  pong: { top: '#D97FAB', mid: '#C35F92', bottom: '#9A3C6E' },
  smw: { top: '#BB81C4', mid: '#A464AE', bottom: '#7E4188' },
  gateway: { top: '#7391C7', mid: '#5677B2', bottom: '#36548B' },
  // 接口速查：跨系统的接口目录，已经不是「系统设置」那一族的面板，给独立主色（API 蓝）
  api: { top: '#5B90F2', mid: '#2F6FE0', bottom: '#1E4A9E' },
  settings: { top: '#6C929B', mid: '#4E7983', bottom: '#2D5760' },
  platform: { top: '#8A8FD0', mid: '#6A70BC', bottom: '#464C94' },
  life: { top: '#38B4B5', mid: '#009C9E', bottom: '#007679' },
  about: { top: '#9794BE', mid: '#7E7AA8', bottom: '#5C5782' },
  profile: { top: '#7A97B3', mid: '#5E7E9D', bottom: '#3D5B78' },
  uiam: { top: '#7B97B3', mid: '#5F7D9D', bottom: '#3E5B78' },
  // 平台外的既有工具：不是 adm 里的业务应用，字形按编码（或名字）认，见 `glyphOf()`
  'magic-api': { top: '#B287D0', mid: '#9459BE', bottom: '#6D4490' },
  consul: { top: '#C984A2', mid: '#B4547E', bottom: '#844061' },
  'redis-insight': { top: '#C87171', mid: '#B23A3A', bottom: '#832E30' },
  dbx: { top: '#758AA8', mid: '#3F5C86', bottom: '#304667' },
  powerjob: { top: '#A2B65E', mid: '#7E9A1F', bottom: '#5E731D' },
  rabbitmq: { top: '#D59954', mid: '#C47112', bottom: '#905514' },
  'node-red': { top: '#AE7166', mid: '#8F3A2A', bottom: '#6A2E25' },
  paper: { top: '#7C8289', mid: '#646A70', bottom: '#43484E' },
}

/** 有矢量字形的编码；`AppTile` 用它判断「画矢量图还是退回名字首字」 */
export const GLYPH_IDS = new Set(Object.keys(APP_TONE).filter((id) => id !== 'paper'))

/**
 * 第三方工具的认脸规则：adm 里的编码是数据，可能写成 `redis-insight` 也可能写成
 * `redisinsight`，中文名各省一份，所以编码之外再按名字兜底一次。
 */
const SKIN_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['magic-api', /magic/i],
  ['consul', /consul/i],
  ['redis-insight', /redis/i],
  ['dbx', /dbx|datagrip|navicat|dbeaver/i],
  ['powerjob', /power\s?-?job/i],
  ['rabbitmq', /rabbit/i],
  ['node-red', /node\s?-?red/i],
]

/** 编码直接命中内置 / 工具字形就用它；否则按编码 + 名字再猜一次；都没有返回 undefined（走首字） */
export function glyphOf(code: string, name?: string): string | undefined {
  if (GLYPH_IDS.has(code)) return code
  const hay = `${code} ${name ?? ''}`
  for (const [id, re] of SKIN_RULES) if (re.test(hay)) return id
  return undefined
}

/** 身份色（= 磁贴中部），给需要单色的地方用 */
export const APP_ACCENT: Record<string, string> = Object.fromEntries(
  Object.entries(APP_TONE).map(([id, tone]) => [id, tone.mid]),
)

/** 系统动作（启动台 / 回到桌面）用石墨色 */
export const PAPER_TONE = APP_TONE.paper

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

/** 相对亮度（WCAG）：只用来判断「白字站在这块底上够不够清楚」 */
function luminance(hex: string): number {
  const lin = hexToRgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

/** 任意身份色 → 同一套明暗；自定义颜色与目录新应用用，内置应用直接查 APP_TONE */
export function toneOf(accent: string): TileTone {
  if (!HEX_RE.test(accent)) return PAPER_TONE
  // 自选色 / 哈希色什么亮度都有，而字形永远是白的：先把主色压进宝石亮度区间，
  // 再按同一比例算顶端与底端，否则浅黄、浅绿上白字会看不清。
  let mid = accent.toUpperCase()
  for (let i = 0; i < 14 && luminance(mid) > 0.24; i += 1) mid = mixHex(mid, '#0A0E18', 0.08)
  for (let i = 0; i < 14 && luminance(mid) < 0.12; i += 1) mid = mixHex(mid, '#FFFFFF', 0.05)
  return {
    top: mixHex(mid, '#FFFFFF', 0.26),
    mid,
    bottom: mixHex(mid, '#0A0E18', 0.26),
  }
}

export function tileVars(tone: TileTone): CSSProperties {
  return {
    '--tile-top': tone.top,
    '--tile-mid': tone.mid,
    '--tile-bottom': tone.bottom,
  } as CSSProperties
}

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {children}
    </svg>
  )
}

export function AppIcon({ id }: { id: string }) {
  switch (id) {
    case 'msg':
      return (
        <Glyph>
          <path d="M6.3 4.5h11.4a3.4 3.4 0 0 1 3.4 3.4v6.3a3.4 3.4 0 0 1-3.4 3.4h-6.1l-4.5 3.1a.85.85 0 0 1-1.34-.7v-2.5a3.4 3.4 0 0 1-2.86-3.3V7.9A3.4 3.4 0 0 1 6.3 4.5Z" />
          <g fill={HOLE}>
            <circle cx="8.1" cy="10.9" r="1.45" />
            <circle cx="12" cy="10.9" r="1.45" />
            <circle cx="15.9" cy="10.9" r="1.45" />
          </g>
        </Glyph>
      )
    case 'alarm':
      return (
        <Glyph>
          <path d="M12 3.1a5.9 5.9 0 0 0-5.9 5.9v3.4l-1.7 2.7a1.05 1.05 0 0 0 .89 1.6h13.4a1.05 1.05 0 0 0 .89-1.6l-1.7-2.7V9A5.9 5.9 0 0 0 12 3.1Z" />
          <path d="M9.2 18.6a2.9 2.9 0 0 0 5.6 0Z" />
        </Glyph>
      )
    case 'dbz':
      return (
        <Glyph>
          <ellipse cx="12" cy="6.1" rx="7.3" ry="2.9" />
          <ellipse cx="12" cy="12" rx="7.3" ry="2.9" opacity=".86" />
          <ellipse cx="12" cy="17.9" rx="7.3" ry="2.9" opacity=".7" />
        </Glyph>
      )
    case 'syn':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth="3.3">
            <path d="M5.7 9.7a6.5 6.5 0 0 1 12.6 0" />
            <path d="M18.3 14.3a6.5 6.5 0 0 1-12.6 0" />
          </g>
          <path d="M21.4 7V12.2L16.4 9.6Z" />
          <path d="M2.6 17V11.8L7.6 14.4Z" />
        </Glyph>
      )
    case 'adm':
      return (
        <Glyph>
          <path d="M12 3 19.2 5.9v5.4c0 4.6-3 8.2-7.2 9.5-4.2-1.3-7.2-4.9-7.2-9.5V5.9Z" />
          <g fill={HOLE}>
            <circle cx="12" cy="10.4" r="2.35" />
            <path d="M10.9 12.2h2.2l.7 4.2h-3.6Z" />
          </g>
        </Glyph>
      )
    case 'jobx':
      return (
        <Glyph>
          <circle cx="12" cy="12" r="8.3" />
          <path d="M12 7.2V12l3.5 2.2" fill="none" stroke={HOLE} strokeWidth="2.4" strokeLinecap="round" />
        </Glyph>
      )
    case 'dtw':
      return (
        <Glyph>
          <path d="M12 21.4C8.2 17.4 4.9 13.6 4.9 10a7.1 7.1 0 0 1 14.2 0c0 3.6-3.3 7.4-7.1 11.4Z" />
          <circle cx="12" cy="10" r="2.5" fill={HOLE} />
        </Glyph>
      )
    case 'dcc':
      return (
        <Glyph>
          <circle cx="10.6" cy="10.6" r="6.9" />
          <circle cx="10.6" cy="10.6" r="3.5" fill={HOLE} />
          <path d="M15.4 15.4 20.6 20.6" stroke="currentColor" strokeWidth="2.9" strokeLinecap="round" fill="none" />
          <path d="M9 10.8l1.3 1.4 2.2-2.6" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </Glyph>
      )
    case 'ieh':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth="2.9" strokeLinecap="round">
            <path d="M8 20V6.4" />
            <path d="M16 4v13.6" opacity=".55" />
          </g>
          <path d="M8 2.9 12 7.7H4Z" />
          <path d="M16 21.1 12 16.3h8Z" opacity=".55" />
        </Glyph>
      )
    case 'oss':
      return (
        <Glyph>
          <path d="M12 2.9 20.1 7.4v9.2L12 21.1 3.9 16.6V7.4Z" opacity=".55" />
          <path d="M12 2.9 20.1 7.4 12 12 3.9 7.4Z" />
          <path d="M12 12v9.1L3.9 16.6V7.4Z" opacity=".82" />
        </Glyph>
      )
    case 'pong':
      return (
        <Glyph>
          <path
            d="M2.8 12h4l2.5-6.4 3.4 12.8 2.4-6.4h6.1"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="19.4" cy="12" r="1.9" />
        </Glyph>
      )
    case 'smw':
      return (
        <Glyph>
          <rect x="6.9" y="2.6" width="10.2" height="6.6" rx="2.2" />
          <path d="M12 9.6v3.6" stroke="currentColor" strokeWidth="2.6" />
          <path d="M12 17.2 8.9 13.2h6.2Z" />
          <rect
            x="6.9"
            y="16.8"
            width="10.2"
            height="4.6"
            rx="2.3"
            opacity=".55"
          />
        </Glyph>
      )
    case 'profile':
      return (
        <Glyph>
          <circle cx="12" cy="8.1" r="4.1" />
          <path
            d="M12 13.4c-4.1 0-7.4 2.8-7.4 6.2a1 1 0 0 0 1 1h12.8a1 1 0 0 0 1-1c0-3.4-3.3-6.2-7.4-6.2Z"
            opacity=".92"
          />
        </Glyph>
      )
    case 'gateway':
      return (
        <Glyph>
          <path d="M2.2 9.4h7.2v5.2H2.2Z" />
          <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M9.4 12h4.6" />
            <path d="M9.4 12c0-3.6 3.4-4.4 3.4-7.4h3.4" />
            <path d="M9.4 12c0 3.6 3.4 4.4 3.4 7.4h3.4" />
          </g>
          <circle cx="19.4" cy="4.4" r="2.4" />
          <circle cx="19.4" cy="12" r="2.4" />
          <circle cx="19.4" cy="19.6" r="2.4" />
        </Glyph>
      )
    case 'api':
      // 契约页 + 端点清单：页＝接口契约，右上折角保证 50px 下仍读作文档；
      // 三行「点＋路径」是端点清单，和消息气泡的三个圆点、网关的分流器都不撞脸。
      return (
        <Glyph>
          <path d="M6.2 2.8h8.2l4.6 4.6v11.8a2.6 2.6 0 0 1-2.6 2.6H6.2a2.6 2.6 0 0 1-2.6-2.6V5.4a2.6 2.6 0 0 1 2.6-2.6Z" />
          <g fill={HOLE}>
            <circle cx="9" cy="8.9" r="1.4" />
            <rect x="11.6" y="7.9" width="4.6" height="2" rx="1" />
            <circle cx="9" cy="12.2" r="1.4" />
            <rect x="11.6" y="11.2" width="4" height="2" rx="1" />
            <circle cx="9" cy="15.5" r="1.4" />
            <rect x="11.6" y="14.5" width="2.9" height="2" rx="1" />
          </g>
        </Glyph>
      )
    case 'settings':
      return (
        <Glyph>
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <rect
              key={deg}
              x="10.4"
              y="2.4"
              width="3.2"
              height="3.6"
              rx="1.5"
              transform={`rotate(${deg} 12 12)`}
            />
          ))}
          <circle cx="12" cy="12" r="7.1" />
          <circle cx="12" cy="12" r="2.9" fill={HOLE} />
        </Glyph>
      )
    case 'platform':
      return (
        <Glyph>
          <circle cx="12" cy="12" r="8.3" fill="none" stroke="currentColor" strokeWidth="2.2" />
          <path
            d="M3.7 12h16.6M12 3.7c2.4 2.3 3.7 5.1 3.7 8.3s-1.3 6-3.7 8.3c-2.4-2.3-3.7-5.1-3.7-8.3S9.6 6 12 3.7Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Glyph>
      )
    case 'life':
      return (
        <Glyph>
          <circle cx="12" cy="12" r="4.4" />
          <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M12 2.4v2.6" />
            <path d="M12 19v2.6" />
            <path d="M2.4 12h2.6" />
            <path d="M19 12h2.6" />
            <path d="M5.2 5.2 7 7" />
            <path d="M17 17l1.8 1.8" />
            <path d="M18.8 5.2 17 7" />
            <path d="M7 17l-1.8 1.8" />
          </g>
        </Glyph>
      )
    case 'about':
      return (
        <Glyph>
          <circle cx="12" cy="12" r="8.6" />
          <g fill={HOLE}>
            <circle cx="12" cy="7.9" r="1.6" />
            <path d="M10.9 10.6h2.2v6.2h-2.2Z" />
          </g>
        </Glyph>
      )
    case 'admin-web':
      return (
        <Glyph>
          <path d="M4.4 20.6V9.4l5.2-2.9v14.1Z" />
          <path d="M9.6 20.6V4.2l10 3.6v12.8Z" />
          <g fill={HOLE}>
            <rect x="12.4" y="9.4" width="2.2" height="2.2" rx=".5" />
            <rect x="16" y="9.4" width="2.2" height="2.2" rx=".5" />
            <rect x="12.4" y="13.4" width="2.2" height="2.2" rx=".5" />
            <rect x="16" y="13.4" width="2.2" height="2.2" rx=".5" />
          </g>
        </Glyph>
      )
    case 'uiam':
      return (
        <Glyph>
          <rect x="2.8" y="9.6" width="18.4" height="4.8" rx="2.4" opacity=".5" />
          <circle cx="12" cy="12" r="3.1" />
        </Glyph>
      )
    case 'magic-api':
      return (
        <Glyph>
          <path d="M4.2 19.8 14.2 9.8" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
          <path d="M12.6 8.2 16.2 4.6l3.2 3.2-3.6 3.6Z" />
          <path d="M18.6 12.4 21.4 9.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="20.4" cy="17.6" r="1.7" />
          <circle cx="6.4" cy="5.6" r="1.5" opacity=".55" />
        </Glyph>
      )
    case 'consul':
      return (
        <Glyph>
          <g fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
            <path d="M12 8.6V6.2" />
            <path d="M9.4 14.6 6.8 16.4" />
            <path d="M14.6 14.6 17.2 16.4" />
          </g>
          <circle cx="12" cy="4" r="2.9" />
          <circle cx="5" cy="18.4" r="2.9" />
          <circle cx="19" cy="18.4" r="2.9" />
          <circle cx="12" cy="13" r="4" />
        </Glyph>
      )
    case 'redis-insight':
      return (
        <Glyph>
          <path d="M13.8 2.6 6.2 13.6h4.8L9.6 21.4 17.6 10.2h-5Z" />
          <circle cx="19.2" cy="4.6" r="1.9" opacity=".7" />
        </Glyph>
      )
    case 'dbx':
      return (
        <Glyph>
          <path d="M12 2.6c4.6 0 8.2 1.6 8.2 3.6v11.6c0 2-3.6 3.6-8.2 3.6s-8.2-1.6-8.2-3.6V6.2c0-2 3.6-3.6 8.2-3.6Z" />
          <ellipse cx="12" cy="6.2" rx="8.2" ry="3.6" fill={HOLE} />
          <path
            d="M4 9.9c1.4 1.5 4.4 2.4 8 2.4s6.6-.9 8-2.4"
            fill="none"
            stroke={HOLE}
            strokeWidth="1.7"
          />
          <path
            d="M4 15.6c1.4 1.5 4.4 2.4 8 2.4s6.6-.9 8-2.4"
            fill="none"
            stroke={HOLE}
            strokeWidth="1.7"
          />
        </Glyph>
      )
    case 'powerjob':
      return (
        <Glyph>
          <path d="M4.4 3.2h15.2L12 11.4Z" />
          <path d="M4.4 20.8h15.2L12 12.6Z" />
        </Glyph>
      )
    case 'rabbitmq':
      return (
        <Glyph>
          <ellipse cx="7.4" cy="6" rx="2.1" ry="4" transform="rotate(-14 7.4 6)" />
          <ellipse cx="16.6" cy="6" rx="2.1" ry="4" transform="rotate(14 16.6 6)" />
          <circle cx="12" cy="14.6" r="6.6" />
          <circle cx="9.4" cy="13.4" r="1.2" fill={HOLE} />
          <circle cx="14.6" cy="13.4" r="1.2" fill={HOLE} />
        </Glyph>
      )
    case 'node-red':
      return (
        <Glyph>
          <rect x="1.8" y="2.6" width="6.8" height="6.8" rx="2.4" />
          <rect x="1.8" y="14.6" width="6.8" height="6.8" rx="2.4" opacity=".72" />
          <circle cx="18.2" cy="12" r="4" />
          <g fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
            <path d="M8.6 6.6c5 .8 4.6 4.2 5.9 5.1" />
            <path d="M8.6 17.4c5-.8 4.6-4.2 5.9-5.1" opacity=".72" />
          </g>
        </Glyph>
      )
    default:
      return (
        <Glyph>
          <rect x="4" y="4" width="16" height="16" rx="4.2" opacity=".8" />
        </Glyph>
      )
  }
}
