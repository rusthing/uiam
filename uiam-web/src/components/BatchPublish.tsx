/**
 * 批量发布：一次把多个网关实例发出去。
 *
 * ## 为什么是三步而不是一步
 *
 * 「选实例 → 预检 → 确认发布」不是流程上的仪式感：
 *
 * - **预检是一道闸门**，不是提示。服务端在预检有任何一项失败时**整批都不动手**
 *   ——KV 没有事务，出现「前两台发完了、第三台根本装不起来」这种半成品状态
 *   是撤不回来的。所以界面必须先把预检结果摆出来，让用户看着它决定。
 * - **需不需要重启只有预检知道**。逐个实例点发布时，网关会用 400 挡住并要求
 *   确认；批量场景下不能弹三次确认框，只能一次性把「哪几台要重启」列清楚，
 *   用户勾一次确认。
 * - **结果必须逐条给**。批量发布是尽力而为，不存在「整体成功」；给一个布尔值
 *   只会让人去挨个猜是哪台失败了。
 */
import { useMemo, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { BatchPublishItem, BatchPublishResult, Gateway } from '../lib/types'
import { useToast } from './Toast'
import { Badge, Modal, Spinner, cx } from './ui'
import { IconAlert, IconCheck, IconRefresh, IconUpload } from './icons'

/** 三种结局的语气：失败红、需要重启黄、其余中性 */
function toneOf(status: string): 'danger' | 'warn' | 'ok' | 'mute' {
  switch (status) {
    case 'failed':
      return 'danger'
    case 'would-restart':
      return 'warn'
    case 'published':
    case 'would-publish':
      return 'ok'
    default:
      return 'mute'
  }
}

function labelOf(status: string): string {
  switch (status) {
    case 'published':
      return '已发布'
    case 'skipped':
      return '未变'
    case 'would-publish':
      return '会热更'
    case 'would-restart':
      return '要重启'
    case 'up-to-date':
      return '已是最新'
    case 'failed':
      return '失败'
    default:
      return status
  }
}

export function BatchPublishDialog({
  open,
  onClose,
  gateways,
  currentId,
  onPublished,
}: {
  open: boolean
  onClose: () => void
  gateways: Gateway[]
  /** 当前选中的实例：默认勾上，批量发布多数时候是「我这条 + 其他几条」 */
  currentId?: string
  onPublished: () => void
}) {
  const toast = useToast()
  const [phase, setPhase] = useState<'select' | 'preview' | 'done'>('select')
  const [selected, setSelected] = useState<string[]>(currentId ? [currentId] : [])
  const [confirmRestart, setConfirmRestart] = useState(false)
  /** 已确认某些实例的 KV 有手工改动、本批按库里的配置覆盖 */
  const [allowKvDrift, setAllowKvDrift] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<BatchPublishResult | null>(null)
  const [result, setResult] = useState<BatchPublishResult | null>(null)
  /** 本批统一的发布备注：只写进发布记录，不影响预检 */
  const [remark, setRemark] = useState('')

  const restarting = useMemo(
    () => (preview?.items ?? []).filter((item) => item.status === 'would-restart'),
    [preview],
  )
  /** 预检被「KV 有手工改动」挡下的实例；服务端把 allowKvDrift 写进了提示语 */
  const driftBlocked = useMemo(
    () =>
      (preview?.items ?? []).filter(
        (item) => item.status === 'failed' && item.message.includes('allowKvDrift'),
      ),
    [preview],
  )

  /** 关窗时把状态清干净：下一次打开应该是全新的一轮，而不是上次的残留 */
  const close = () => {
    onClose()
    setPhase('select')
    setPreview(null)
    setResult(null)
    setConfirmRestart(false)
    setAllowKvDrift(false)
    setRemark('')
    setSelected(currentId ? [currentId] : [])
  }

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]))
    // 改动选择就作废上次的预检结果：拿旧结论去发新一批是最容易出错的地方
    setPreview(null)
    setAllowKvDrift(false)
    setPhase('select')
  }

  const runPreview = async (override?: boolean) => {
    setBusy(true)
    try {
      const data = await api.publish.publishBatch({
        ids: selected,
        dryRun: true,
        force: false,
        confirmRestart: false,
        allowKvDrift: override ?? allowKvDrift,
      })
      setPreview(data)
      setPhase('preview')
      // 需要重启时默认**不**勾选：这是要人主动确认的事，不能顺手带上
      setConfirmRestart(!data.items.some((item) => item.status === 'would-restart'))
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const runPublish = async () => {
    setBusy(true)
    try {
      const data = await api.publish.publishBatch({
        ids: selected,
        dryRun: false,
        force: false,
        confirmRestart,
        allowKvDrift,
        remark: remark.trim() || null,
      })
      setResult(data)
      setPhase('done')
      onPublished()
      if (data.failed === 0) {
        toast.success(`已发布 ${data.published} 个实例`)
      } else {
        toast.error(`${data.failed} 个实例没有发布成功`)
      }
    } catch (e) {
      toast.error((e as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const title =
    phase === 'select' ? '批量发布' : phase === 'preview' ? '预检结果' : '发布结果'

  return (
    <Modal
      open={open}
      onClose={close}
      title={title}
      width={620}
      busy={busy}
      description={
        phase === 'select'
          ? '选中要发布的实例。会先把每一个都预检一遍，有任何一台装不起来就整批不动手。'
          : undefined
      }
      footer={({ requestClose }) => (
        <>
          <button className="btn btn-sm" onClick={requestClose} disabled={busy}>
            {phase === 'done' ? '关闭' : '取消'}
          </button>
          {phase === 'preview' && (
            <button
              className="btn btn-sm"
              onClick={() => setPhase('select')}
              disabled={busy}
            >
              返回重选
            </button>
          )}
          {phase === 'select' && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => runPreview()}
              disabled={busy || selected.length === 0}
            >
              {busy ? <Spinner size={12} /> : <IconRefresh size={13} />} 预检
            </button>
          )}
          {phase === 'preview' && (
            <button
              className="btn btn-primary btn-sm"
              onClick={runPublish}
              disabled={
                busy ||
                (restarting.length > 0 && !confirmRestart) ||
                (driftBlocked.length > 0 && !allowKvDrift)
              }
            >
              {busy ? <Spinner size={12} /> : <IconUpload size={13} />} 确认发布
            </button>
          )}
        </>
      )}
    >
      {phase === 'select' && (
        <div className="bp-list">
          {gateways.length === 0 && <p className="muted">还没有网关实例。</p>}
          {gateways.length > 0 && (
            <div className="bp-actions">
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setSelected(gateways.map((g) => g.id))
                  setPreview(null)
                }}
              >
                全选
              </button>
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setSelected([])
                  setPreview(null)
                }}
              >
                清空
              </button>
              <span className="muted">已选 {selected.length} / {gateways.length}</span>
            </div>
          )}
          {gateways.map((g) => (
            <label key={g.id} className={cx('bp-row', selected.includes(g.id) && 'on')}>
              <input
                type="checkbox"
                checked={selected.includes(g.id)}
                onChange={() => toggle(g.id)}
              />
              <span className="bp-name">{g.name}</span>
              <span className="chip">{g.code}</span>
              <span className="bp-key mono">{g.consulKey}</span>
              {!g.enabled && <Badge tone="mute">停用</Badge>}
            </label>
          ))}

          <div className="grid gap-1.5">
            <label className="text-[12px] text-ink-soft" htmlFor="batch-publish-remark">
              发布备注（可选，本批统一）
            </label>
            <textarea
              id="batch-publish-remark"
              className="input min-h-[56px] resize-y"
              rows={2}
              maxLength={200}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              placeholder="例如：合并 consul 的 /v1 路由"
            />
            <span className="text-[11px] leading-relaxed text-ink-mute">
              {remark.length}/200 · 每个实例的发布记录都会写入同一条备注
            </span>
          </div>
        </div>
      )}

      {phase !== 'select' && (
        <>
          {(phase === 'preview' ? preview : result)?.warnings.map((note) => (
            <div className="bp-note warn" key={note}>
              <IconAlert size={13} />
              <span>{note}</span>
            </div>
          ))}

          {phase === 'preview' && driftBlocked.length > 0 && (
            <label className="bp-confirm">
              <input
                type="checkbox"
                checked={allowKvDrift}
                onChange={(e) => {
                  const next = e.target.checked
                  setAllowKvDrift(next)
                  // 带着标记重新预检，让列表如实反映「放行后会怎样」，
                  // 否则界面会一边显示「失败」一边让人点确认发布
                  void runPreview(next)
                }}
              />
              <span>
                我已确认这 {driftBlocked.length} 个实例的 Consul KV 有手工改动
                （{driftBlocked.map((item) => item.name).join('、')}），本批按库里的配置覆盖。
                <b>更安全的做法</b>是先把 KV 改动同步回数据库。
              </span>
            </label>
          )}

          {phase === 'preview' && restarting.length > 0 && (
            <label className="bp-confirm">
              <input
                type="checkbox"
                checked={confirmRestart}
                onChange={(e) => setConfirmRestart(e.target.checked)}
              />
              <span>
                我知道这 {restarting.length} 个实例发布后需要<b>重启网关</b>才会生效：
                {restarting.map((item) => item.name).join('、')}
              </span>
            </label>
          )}

          <div className="bp-list">
            {(phase === 'preview' ? preview : result)?.items.map((item) => (
              <BatchRow key={item.gatewayId} item={item} />
            ))}
          </div>

          {phase === 'done' && result && (
            <p className="muted bp-sum">
              已发布 {result.published} 个，未变 {result.skipped} 个，失败 {result.failed} 个。
              发布只代表配置中心收下了——真正生效与否要看各实例的回执。
            </p>
          )}
        </>
      )}
    </Modal>
  )
}

function BatchRow({ item }: { item: BatchPublishItem }) {
  return (
    <div className="bp-row static">
      <Badge tone={toneOf(item.status)}>{labelOf(item.status)}</Badge>
      <span className="bp-name">{item.name}</span>
      {item.version !== null && item.version !== undefined && (
        <span className="chip">v{item.version}</span>
      )}
      <span className="bp-msg">{item.message}</span>
      {item.status === 'published' && <IconCheck size={13} className="bp-ok" />}
    </div>
  )
}
