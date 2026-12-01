/**
 * 发布回执面板：把「发了」变成「生效了」。
 *
 * 发布接口只能保证 Consul KV 写成功。网关什么时候读到、要不要重启、配置是不是
 * 根本装不起来，只有各副本自己知道——它们把结论写回配置中心，这里读回来看。
 *
 * ## 为什么自动轮询但会停
 *
 * 热更新通常在 1～2 秒内完成（配置中心 watch 立刻推），所以打开面板先连拉几次。
 * 但也可能永远等不到（配置写错要人改、结构性变更要人等窗口重启），所以拉满
 * {@link MAX_POLLS} 次就停下来，改成手动「再查一次」。一直转圈会让人以为
 * 再等一会儿就好了。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { GatewayReceipts } from '../lib/types'
import { Badge, Spinner, cx } from './ui'
import { IconRefresh } from './icons'

/** 自动重试次数：约 30 秒。热更新远快于此，等不到的也不会靠多拉几次等到 */
const MAX_POLLS = 10
/** 两次拉取之间的间隔 */
const POLL_INTERVAL_MS = 3000

/** 状态 → 文案与色调 */
const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'danger' | 'mute' }> = {
  applied: { label: '已生效', tone: 'ok' },
  pending: { label: '等重启', tone: 'warn' },
  'load-failed': { label: '装不起来', tone: 'danger' },
  mismatched: { label: '未生效', tone: 'warn' },
  stale: { label: '回执过期', tone: 'mute' },
}

export function ReceiptsPanel({
  gatewayId,
  /** 发布一次就换一个 key，用来重置轮询状态 */
  refreshKey,
}: {
  gatewayId: string
  refreshKey?: string | number
}) {
  const [data, setData] = useState<GatewayReceipts | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [polls, setPolls] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const next = await api.publish.receipts(gatewayId)
      if (!alive.current) return
      setData(next)
      setError(null)
    } catch (e) {
      if (!alive.current) return
      setError((e as Error).message)
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [gatewayId])

  useEffect(() => {
    alive.current = true
    setData(null)
    setError(null)
    setPolls(0)
    return () => {
      alive.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [gatewayId, refreshKey])

  // 第一拍立刻拉，之后按间隔重试；全生效或拉满次数就停
  useEffect(() => {
    if (!gatewayId) return
    if (polls >= MAX_POLLS) return
    // 全生效之后不再打扰：再拉也不会变成「更生效」
    if (data?.summary === 'all') return

    timer.current = setTimeout(() => {
      void load().finally(() => setPolls((n) => n + 1))
    }, polls === 0 ? 0 : POLL_INTERVAL_MS)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [gatewayId, polls, data?.summary, load])

  const done = data?.summary === 'all'
  const exhausted = polls >= MAX_POLLS && !done

  return (
    <div className="grid gap-2 rounded-xl border border-line bg-surface-sunken px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-[12px] font-medium text-ink">生效情况</span>
        {data && (
          <Badge tone={done ? 'ok' : data.summary === 'none' ? 'mute' : 'warn'}>
            {done
              ? `全部 ${data.instances.length} 个副本已生效`
              : data.summary === 'none'
                ? '还没收到回执'
                : `${data.instances.filter((i) => i.status === 'applied').length}/${data.instances.length} 已生效`}
          </Badge>
        )}
        <button
          className={cx('btn btn-sm ml-auto', loading && 'is-busy')}
          onClick={() => void load()}
          aria-busy={loading}
        >
          {loading ? <Spinner size={12} /> : <IconRefresh size={12} />}
          <span className="ml-1">再查一次</span>
        </button>
      </div>

      {error && (
        <p className="text-[11.5px] leading-relaxed text-danger">
          读回执失败：{error}（这是管理面到 Consul 的问题，不代表网关没生效）
        </p>
      )}

      {data && data.instances.length > 0 && (
        <ul className="grid gap-1.5">
          {data.instances.map((item) => {
            const meta = STATUS[item.status] ?? { label: item.status, tone: 'mute' as const }
            return (
              <li
                key={item.instance}
                className="grid grid-cols-[1fr_auto] items-start gap-x-2 rounded-lg bg-surface px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="mono truncate text-[11.5px] text-ink">{item.instance}</span>
                    <span className="shrink-0 text-[10.5px] text-ink-mute">{item.version}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-ink-mute">{item.detail}</p>
                </div>
                <Badge tone={meta.tone}>{meta.label}</Badge>
              </li>
            )
          })}
        </ul>
      )}

      {data && data.instances.length === 0 && (
        <p className="text-[11.5px] leading-relaxed text-ink-mute">
          一条回执都没有。网关可能还没发布过、是 2.0.16 之前的版本（不写回执），
          或者连不上配置中心。
        </p>
      )}

      {data && data.warnings.length > 0 && (
        <ul className="grid gap-0.5">
          {data.warnings.map((warning) => (
            <li key={warning} className="text-[11px] leading-relaxed text-warn">
              {warning}
            </li>
          ))}
        </ul>
      )}

      {exhausted && !done && data && data.instances.length > 0 && (
        <p className="text-[11px] leading-relaxed text-ink-mute">
          已经查了 {MAX_POLLS} 次还是这个结果。热更新通常几秒内完成，等不到一般是有原因的：
          结构性变更要人重启、配置本身写错了、或者某个副本已经不在。
        </p>
      )}
    </div>
  )
}
