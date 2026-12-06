/**
 * 窗口级刷新：标题栏右上角那一下「按了之后重新取数」的广播。
 *
 * 外壳不该知道窗口里装的是什么——网关窗口要同时刷实例列表和整棵子树，iframe
 * 子应用要整篇重载文档，联邦模块重挂一次就够了。这些差异留在各自的应用里，
 * 外壳只负责「按一下」，再由应用自己决定刷什么。
 *
 * 没人接的应用（联邦模块、生活 / 设置这类内置面板）由 `Window.tsx` 退化成
 * 内容区整块重挂：等价于「关掉再开一次窗口」，但位置、尺寸、焦点都不动。
 */
type Handler = () => void

/** 按 app.id 记（一个应用只有一扇窗，和 titles / paths 的口径一致） */
const handlers = new Map<string, Set<Handler>>()

/**
 * 订阅本应用的刷新；返回退订函数。
 *
 * 应用卸载时集合必须清空，否则下次开窗重挂之后会同时调到一个已经死掉的
 * setState，表现为「点刷新闪一下又变回旧数据」。
 */
export function onWindowRefresh(appId: string, fn: Handler): () => void {
  let set = handlers.get(appId)
  if (!set) {
    set = new Set()
    handlers.set(appId, set)
  }
  set.add(fn)
  return () => {
    const cur = handlers.get(appId)
    if (!cur) return
    cur.delete(fn)
    if (cur.size === 0) handlers.delete(appId)
  }
}

/** 返回是否有人接管；没人接管时调用方要自己重挂内容区 */
export function emitWindowRefresh(appId: string): boolean {
  const set = handlers.get(appId)
  if (!set || set.size === 0) return false
  // 拷一份再遍历：处理器里退订（比如刷新顺手重建）不应该打断这一轮
  for (const fn of [...set]) fn()
  return true
}