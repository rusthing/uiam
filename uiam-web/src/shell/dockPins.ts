/**
 * Dock 固定项的账号偏好与授权协调。
 *
 * `ids` 保留用户的完整选择：当前目录未授权的项只在渲染时隐藏，不立刻从偏好里
 * 删除，否则一次请求失败或角色调整就会造成不可恢复的“任务栏空了”。
 * `catalog` 记录上次成功目录中的受管应用，用来区分授权变化与用户主动清空。
 */

export interface PinPreference {
  ids: string[]
  catalog: string[]
}

export const EMPTY_PIN_PREFERENCE: PinPreference = { ids: [], catalog: [] }

export function pinStorageKey(prefix: string, userId: string): string {
  return `${prefix}:${userId || 'anonymous'}`
}

function unique(ids: string[]): string[] {
  return ids.filter((id, index, all) => all.indexOf(id) === index)
}

/**
 * 成功目录到达后协调固定项。
 *
 * - 首次使用且默认项有可见应用时，保留默认项，不把全部应用都塞进 Dock；
 * - 授权变化导致没有任何可见固定项时，先用可用的默认项补位，默认项不可用时
 *   补入全部已授权应用（例如角色只剩 `adm`，Dock 至少能看到 `adm`）；
 * - 同一目录内手动清空后，`ids` 与 `catalog` 都是当前状态，刷新保持为空。
 */
export function reconcilePinned(
  pref: PinPreference,
  snapshot: { available: string[]; catalog: string[] },
  defaults: string[],
): PinPreference {
  const availableSet = new Set(snapshot.available)
  const catalogSet = new Set(snapshot.catalog)
  const ids = unique(pref.ids)
  const visibleCount = ids.filter((id) => availableSet.has(id)).length
  const firstCatalog = pref.catalog.length === 0
  const removed = pref.catalog.some((id) => !catalogSet.has(id))
  const shouldSeed = visibleCount === 0 && (firstCatalog || removed)

  if (!shouldSeed) {
    return { ids, catalog: snapshot.catalog.slice() }
  }

  const preferred = defaults.filter((id) => availableSet.has(id))
  const seed = preferred.length > 0 ? preferred : snapshot.available.filter((id) => availableSet.has(id))
  return {
    ids: unique([...ids, ...seed]),
    catalog: snapshot.catalog.slice(),
  }
}

export function parsePinPreference(raw: string | null): PinPreference | null {
  if (raw === null) return null
  try {
    const value = JSON.parse(raw) as { ids?: unknown; catalog?: unknown } | unknown[] | null
    if (Array.isArray(value)) {
      return { ids: value.filter((id): id is string => typeof id === 'string'), catalog: [] }
    }
    if (value && Array.isArray(value.ids)) {
      return {
        ids: value.ids.filter((id): id is string => typeof id === 'string'),
        catalog: Array.isArray(value.catalog)
          ? value.catalog.filter((id): id is string => typeof id === 'string')
          : [],
      }
    }
  } catch {
    // 脏 JSON 按没有偏好处理，调用方回退默认值。
  }
  return null
}

export function readPinPreference(
  storage: Pick<Storage, 'getItem'>,
  key: string,
): PinPreference | null {
  try {
    return parsePinPreference(storage.getItem(key))
  } catch {
    return null
  }
}

export function writePinPreference(
  storage: Pick<Storage, 'setItem'>,
  key: string,
  pref: PinPreference,
): void {
  try {
    storage.setItem(key, JSON.stringify(pref))
  } catch {
    // 隐私模式：只在本次会话生效。
  }
}
