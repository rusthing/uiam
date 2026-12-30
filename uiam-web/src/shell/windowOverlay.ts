/**
 * 窗口内弹层宿主（Context）。
 *
 * 内置应用（接口速查、网关配置、系统设置……）都渲染在窗口的 `.win-body` 里，
 * 但它们用的 `components/ui.tsx` 弹层（Modal / Drawer）是 `createPortal` 到
 * `document.body` 的：`fixed inset-0` 以整个桌面视口为包含块，一弹出就铺满整屏，
 * 盖住菜单栏、越过窗口底边，遮罩也把桌面上的其它窗口一起压暗。
 *
 * 正确口径和联邦应用一致（见 `.federation-app` 的注释）：弹层只属于它所在的
 * 窗口。`Window.tsx` 在窗口内容区挂一块 `.win-overlay-host`（transform 建
 * fixed 包含块 + overflow clip），并通过这个 Context 交给应用；弹层有宿主就
 * portal 进去，没有（桌面层的应用菜单、单测）才退回 `document.body`。
 */
import { createContext, useContext } from 'react'

export const WindowOverlayContext = createContext<HTMLElement | null>(null)

export function useWindowOverlayHost(): HTMLElement | null {
  return useContext(WindowOverlayContext)
}
