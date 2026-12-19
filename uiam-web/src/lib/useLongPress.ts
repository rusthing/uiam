/**
 * 触屏长按：桌面 / Dock 上的图标没有右键，长按是打开同一份菜单的唯一手势。
 *
 * ## 只认 touch / pen
 *
 * 鼠标左键按住不动在 Dock 上是「准备拖拽重排」，500ms 后弹菜单会把重排毁掉；
 * 而鼠标本来就有右键，不需要长按兜底。
 *
 * ## 为什么要吞掉一次 click
 *
 * 长按弹菜单发生在按住期间，松手时浏览器仍会补一次 click。不拦的话菜单刚出来，
 * 应用也被顺手打开了——两个动作叠在一起，用户看到的是「菜单闪一下就没了」。
 * 标记一直留到下一次 pointerdown 或下一次 click，谁先来谁消费。
 */
import { useCallback, useEffect, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

/** 按住多久算长按：和 Android 系统长按菜单同一量级，太短会和点按抢 */
export const LONG_PRESS_MS = 500
/** 手指抖动容忍：超出的就是滑动，不再算长按 */
export const LONG_PRESS_TOLERANCE = 8

export interface LongPressPoint {
  clientX: number
  clientY: number
}

export interface LongPressHandlers {
  onPointerDown: (e: ReactPointerEvent) => void
  onPointerMove: (e: ReactPointerEvent) => void
  onPointerUp: () => void
  onPointerCancel: () => void
  onPointerLeave: () => void
}

export interface LongPressOptions {
  delay?: number
  tolerance?: number
}

export function useLongPress(
  onLongPress: (at: LongPressPoint) => void,
  { delay = LONG_PRESS_MS, tolerance = LONG_PRESS_TOLERANCE }: LongPressOptions = {},
) {
  const timer = useRef<number | null>(null)
  const origin = useRef<LongPressPoint | null>(null)
  /** 已经弹过菜单：松手补发的那次 click 要吃掉 */
  const fired = useRef(false)

  const stop = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    origin.current = null
  }, [])

  // 组件卸载时别把定时器留到下一次弹菜单
  useEffect(() => stop, [stop])

  const onPointerDown = (e: ReactPointerEvent) => {
    // 每次按下都先清掉上一次的标记：这一次的 click 该照常执行
    fired.current = false
    if (e.pointerType === 'mouse' || e.button !== 0) return
    stop()
    const at = { clientX: e.clientX, clientY: e.clientY }
    origin.current = at
    timer.current = window.setTimeout(() => {
      timer.current = null
      origin.current = null
      fired.current = true
      onLongPress(at)
    }, delay)
  }

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!origin.current) return
    const dx = e.clientX - origin.current.clientX
    const dy = e.clientY - origin.current.clientY
    if (Math.hypot(dx, dy) > tolerance) stop()
  }

  // 松手、划出、系统打断都算放弃；`fired` 不动，留给紧接着的 click 去消费
  const handlers: LongPressHandlers = {
    onPointerDown,
    onPointerMove,
    onPointerUp: stop,
    onPointerCancel: stop,
    onPointerLeave: stop,
  }

  /** 在 click 里调用：长按已经弹过菜单就返回 true，调用方要拦掉这次点击 */
  const consumeClick = useCallback(() => {
    const hit = fired.current
    fired.current = false
    return hit
  }, [])

  /**
   * 只读：这次按下是不是已经长按弹过菜单。给 `contextmenu` 用——Android 在长按
   * 之后还会补一次系统菜单事件，别拿它把刚弹出来的菜单重开一遍。
   */
  const didLongPress = useCallback(() => fired.current, [])

  return { handlers, consumeClick, didLongPress }
}

/**
 * 长按弹出来的菜单，第一项就长在指头底下。松手时浏览器补发的那一次 click 会直接
 * 点中它（「打开」/「切换到前台」），用户看到的是菜单一闪、应用被开走。
 *
 * 只挡「长按那一次松手」的 click：菜单弹出后用户又按下过（`pressed`），后面那次
 * pointerup 属于新的点按，不能连它一起挡——否则整个菜单点不动。
 *
 * @param active 这份菜单是不是长按弹出来的（右键弹的不用管）
 */
export function useReleaseClickGuard(active: boolean) {
  useEffect(() => {
    if (!active) return
    let pressed = false
    let armed = false
    const onDown = () => {
      pressed = true
    }
    const onUp = () => {
      if (pressed) {
        pressed = false
        return
      }
      armed = true
      window.setTimeout(() => {
        armed = false
      }, 250)
    }
    const onClick = (e: MouseEvent) => {
      if (!armed) return
      armed = false
      e.preventDefault()
      e.stopPropagation()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('pointerup', onUp, true)
    document.addEventListener('click', onClick, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('pointerup', onUp, true)
      document.removeEventListener('click', onClick, true)
    }
  }, [active])
}
