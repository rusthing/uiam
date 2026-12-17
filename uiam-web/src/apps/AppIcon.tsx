/**
 * 应用图标 · 光轴节点（24×24 视框 / 2px 描边 / currentColor 上色）
 *
 * 与业务界面图标（components/icons.tsx）分开：那些是 16px 的界面图标，这几个要放到
 * 磁贴里（Dock 50 / 启动台 68 / 组件 34·44 / 窗口标题 16），线条粗细和视觉重心都不一样。
 *
 * 字形由 deliverables/app-icons-redesign-20261217/build_icons.py 生成，与站点 favicon
 * 是同一份单一真源；`APP_ACCENT` 是各应用主色，磁贴底色统一 #0E131B，前景取这里。
 * 目录里新增的应用没有字形时由 AppTile 回落到首字，不在这里临时补画。
 */
import type { SVGProps } from 'react'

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

export const APP_ACCENT: Record<string, string> = {
  'adm': '#9A8CFF',
  'jobx': '#3AD39F',
  'msg': '#58B6FF',
  'alarm': '#FF8A5C',
  'dbz': '#B78CFA',
  'dtw': '#3EE0D0',
  'syn': '#FBBF24',
  'dcc': '#35CFE6',
  'ieh': '#BFD65A',
  'oss': '#6E9BFF',
  'pong': '#FF7FA8',
  'smw': '#DE8CF2',
  'gateway': '#DCE3EE',
  'api': '#DCE3EE',
  'settings': '#DCE3EE',
  'life': '#DCE3EE',
  'about': '#DCE3EE',
  'admin-web': '#AEB8C9',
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
