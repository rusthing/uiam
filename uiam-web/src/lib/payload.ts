/**
 * 实体 → 提交载荷。
 *
 * 存在的理由只有一个：uiam 的更新接口是 **PUT 全量**，漏一个字段就等于把它清空。
 * 「在图上点一下启用」这种操作最容易犯这个错——只想着 `enabled`，忘了 `addrs_json`。
 * 所以所有「改一个字段」的地方都用 `as*Payload(entity)` 铺底再覆盖。
 */
import type {
  Balancer,
  BalancerPayload,
  Listener,
  ListenerPayload,
  Route,
  RoutePayload,
} from './types'

/** 桌面应用编码：空串/纯空白在提交时归一为 null（解除绑定）。 */
export function normalizeAppCode(value: string | null | undefined): string | null {
  const code = value?.trim() ?? ''
  return code || null
}

/** 与 uiam 发布校验保持一致；空值表示未绑定，也视为合法。 */
export function isValidAppCode(value: string | null | undefined): boolean {
  const code = value?.trim() ?? ''
  return code === '' || /^[a-z0-9-]{1,50}$/.test(code)
}

export function asListenerPayload(l: Listener): ListenerPayload {
  return {
    id: l.id,
    gatewayId: l.gatewayId,
    kind: l.kind,
    sortNo: l.sortNo,
    addrsJson: l.addrsJson,
    remark: l.remark ?? null,
    enabled: l.enabled,
  }
}

export function asRoutePayload(r: Route): RoutePayload {
  return {
    id: r.id,
    listenerId: r.listenerId,
    name: r.name,
    matcherJson: r.matcherJson,
    toJson: r.toJson,
    logJson: r.logJson ?? null,
    filtersJson: r.filtersJson ?? null,
    // 超时与限流不在路由表单的「基础」页里常改，但 PUT 是全量：
    // 漏带就等于把库里手写好的配置清空，所以铺底时一定要带上。
    timeoutJson: r.timeoutJson ?? null,
    limitJson: r.limitJson ?? null,
    apiJson: r.apiJson ?? null,
    appCode: normalizeAppCode(r.appCode),
    identityMode: r.identityMode ?? null,
    auth: r.auth,
    enabled: r.enabled,
  }
}

export function asBalancerPayload(b: Balancer): BalancerPayload {
  return {
    id: b.id,
    gatewayId: b.gatewayId,
    name: b.name,
    configJson: b.configJson,
    remark: b.remark ?? null,
    enabled: b.enabled,
  }
}
