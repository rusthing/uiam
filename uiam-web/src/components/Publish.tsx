/**
 * 发布链路的三块界面：预览抽屉、发布确认、结果回执。
 *
 * 顺序即设计——**先看预览，再发布，最后看回执**：
 *
 * - 预览里能看到的 `toml` 就是即将 PUT 到 KV 的那份字节流（与 `release.content`
 *   逐字节相同），所以「预览没问题」等于「发出去的就是这个」；
 * - 结构性变更（监听地址、监听器增减、LB、pingora-conf）必须勾选确认才能发，
 *   因为这会让网关重启、在途请求会断；
 * - 回执把 `consulKey` / `modifyIndex` / 告警一起列出来：发布成功不等于生效，
 *   要核对「写到了哪个键」和「网关有没有可能读到」。
 */
import { useEffect, useState } from 'react'
import type { GatewayImportSource, PublishResult, RenderPreview } from '../lib/types'
import { api } from '../lib/api'
import { shortChecksum } from '@/lib/config-format'
import { formatMs } from '@/lib/format'
import { CodeView } from './CodeView'
import { ReceiptsPanel } from './Receipts'
import { Badge, Drawer, Modal, Spinner } from './ui'
import { IconAlert, IconCheck, IconInfo } from './icons'

/** 生产发布前核对 KV 现状：内容不同就必须显式确认覆盖，避免把手工维护的配置冲掉 */
async function sha256Hex(text: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function CountChip({ label, value }: { label: string; value: number }) {
  return (
    <span className="inline-flex items-baseline gap-1 rounded-lg border border-line bg-surface-sunken px-2 py-1 text-[11.5px] text-ink-mute">
      {label}
      <b className="text-[13px] font-semibold text-ink">{value}</b>
    </span>
  )
}

function WarningList({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null
  return (
    <ul className="grid gap-1.5 rounded-xl border border-[color-mix(in_srgb,var(--warn)_32%,transparent)] bg-warn-soft px-3 py-2.5">
      {warnings.map((w, i) => (
        <li key={i} className="flex items-start gap-1.5 text-[12px] leading-relaxed text-ink">
          <IconAlert size={13} className="mt-[3px] shrink-0 text-warn" />
          <span className="min-w-0">{w}</span>
        </li>
      ))}
    </ul>
  )
}

export function StructuralBanner({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--warn)_40%,transparent)] bg-warn-soft px-3 py-2.5">
      <IconAlert size={15} className="mt-0.5 shrink-0 text-warn" />
      <div className="min-w-0 text-[12.5px] leading-relaxed text-ink">
        <p className="font-medium text-warn">本次变更需要重启网关才能生效</p>
        <p className="mt-0.5 text-ink-soft">{text}</p>
      </div>
    </div>
  )
}

/** 渲染预览抽屉 */
export function PreviewDrawer({
  open,
  onClose,
  preview,
  loading,
  error,
  onPublish,
}: {
  open: boolean
  onClose: () => void
  preview?: RenderPreview
  loading: boolean
  error?: Error
  onPublish: () => void
}) {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={860}
      title="渲染预览"
      subtitle="仅预览，不会保存或发布；这段文本与实际发布的内容完全一致。"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button className="btn btn-primary" onClick={onPublish} disabled={loading || !!error}>
            去发布
          </button>
        </>
      }
    >
      <div className="grid gap-3 p-5">
        {loading && (
          <div className="flex items-center gap-2 py-10 text-[13px] text-ink-mute">
            <Spinner size={15} /> 正在渲染…
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-danger-soft px-3 py-2.5 text-[12.5px] text-danger">
            渲染失败：{error.message}
          </div>
        )}
        {preview && !loading && (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <CountChip label="HTTP 监听器" value={preview.httpListeners} />
              <CountChip label="TCP 监听器" value={preview.tcpListeners} />
              <CountChip label="路由" value={preview.routes} />
              <CountChip label="TCP 路由" value={preview.tcpRoutes} />
              <CountChip label="负载均衡器" value={preview.balancers} />
              <span className="ml-auto mono text-[11px] text-ink-mute" title={preview.checksum}>
                sha256 {shortChecksum(preview.checksum)}
              </span>
            </div>
            {preview.structuralChange && <StructuralBanner text={preview.structuralChange} />}
            <WarningList warnings={preview.warnings} />
            <CodeView code={preview.toml} maxHeight={560} />
          </>
        )}
      </div>
    </Drawer>
  )
}

/** 发布确认弹窗 */
export function PublishDialog({
  open,
  onClose,
  gatewayId,
  consulKey,
  preview,
  loading,
  previewError,
  busy,
  error,
  onConfirm,
}: {
  open: boolean
  onClose: () => void
  gatewayId?: string
  consulKey?: string
  preview?: RenderPreview
  loading: boolean
  previewError?: Error
  busy: boolean
  error?: string
  onConfirm: (opts: {
    force: boolean
    confirmRestart: boolean
    allowKvDrift: boolean
    remark?: string | null
  }) => void
}) {
  const [force, setForce] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  /** 发布备注：空串不提交，服务端按「未填写」处理 */
  const [remark, setRemark] = useState('')
  /** Consul 里这份 key 的现状；读取失败时保持 null，不冒充「没有内容」 */
  const [kv, setKv] = useState<GatewayImportSource | null>(null)
  const [kvBusy, setKvBusy] = useState(false)
  const [kvChecksum, setKvChecksum] = useState<string | null>(null)
  const [kvHashDone, setKvHashDone] = useState(false)
  const [overwriteOk, setOverwriteOk] = useState(false)
  /** 浏览器没读到 KV、但服务端回读发现漂移时用：不能让用户卡在「唯一入口读不到」上 */
  const [serverDriftOk, setServerDriftOk] = useState(false)

  useEffect(() => {
    if (open) {
      setForce(false)
      setConfirmed(false)
      setOverwriteOk(false)
      setServerDriftOk(false)
      setRemark('')
    }
  }, [open])

  // 发布确认打开时先读一次 KV，只读不写。读不到就明确说读不到，
  // 不能让「KV 里其实有手工配置」这种事实在按下确认后才暴露。
  useEffect(() => {
    if (!open || !gatewayId) {
      setKv(null)
      setKvChecksum(null)
      setKvHashDone(false)
      return
    }
    let cancelled = false
    setKvBusy(true)
    setKv(null)
    setKvChecksum(null)
    setKvHashDone(false)
    api.importToml
      .source(gatewayId, consulKey)
      .then((source) => {
        if (!cancelled) setKv(source)
      })
      .catch(() => {
        if (!cancelled) setKv(null)
      })
      .finally(() => {
        if (!cancelled) setKvBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, gatewayId, consulKey])

  useEffect(() => {
    if (!kv?.found || !preview) {
      setKvChecksum(null)
      setKvHashDone(false)
      return
    }
    let cancelled = false
    setKvHashDone(false)
    sha256Hex(kv.content)
      .then((sum) => {
        if (cancelled) return
        setKvChecksum(sum)
        setKvHashDone(true)
      })
      .catch(() => {
        if (cancelled) return
        setKvChecksum(null)
        setKvHashDone(true)
      })
    return () => {
      cancelled = true
    }
  }, [kv, preview?.checksum])

  const structural = preview?.structuralChange ?? null
  const needConfirm = Boolean(structural)
  const kvDrift = Boolean(kv?.found && preview && kvChecksum && kvChecksum !== preview.checksum)
  const kvUnverified = Boolean(kv?.found && preview && kvHashDone && !kvChecksum)
  const kvReady = !kvBusy && (!kv?.found || kvHashDone)
  const serverDrift = Boolean(error?.includes('allowKvDrift'))
  /** 库里没有上一版可比对时，服务端给不出 structuralChange；覆盖一份现有 KV 不能冒充「只热更新」 */
  const structureUnknown = Boolean((kvDrift || kvUnverified) && !structural)
  const canSubmit =
    !busy &&
    !loading &&
    !previewError &&
    kvReady &&
    (!needConfirm || confirmed) &&
    ((!kvDrift && !kvUnverified) || overwriteOk) &&
    (!serverDrift || serverDriftOk)

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={620}
      title="发布到 Consul KV"
      description="发布会把当前配置生成完整配置文本，记一个版本，再写入网关正在读取的配置项。"
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className="btn btn-primary"
              onClick={() =>
              onConfirm({
                force,
                confirmRestart: confirmed,
                allowKvDrift: overwriteOk || serverDriftOk,
                remark: remark.trim() || null,
              })
            }
            disabled={!canSubmit}
          >
            {busy ? '发布中…' : '确认发布'}
          </button>
        </>
      }
    >
      <div className="grid gap-3">
        {loading && (
          <div className="flex items-center gap-2 py-6 text-[13px] text-ink-mute">
            <Spinner size={15} /> 正在渲染并比对上一版…
          </div>
        )}
        {previewError && (
          <div className="rounded-xl border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-danger-soft px-3 py-2.5 text-[12.5px] text-danger">
            渲染失败：{previewError.message}
          </div>
        )}
        {preview && !loading && (
          <>
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-line bg-surface-sunken px-3 py-2.5 text-[12px]">
              <div>
                <p className="text-ink-mute">内容摘要</p>
                <p className="mono mt-0.5 text-ink">{shortChecksum(preview.checksum)}</p>
              </div>
              <div>
                <p className="text-ink-mute">构成</p>
                <p className="mt-0.5 text-ink">
                  {preview.httpListeners + preview.tcpListeners} 监听器 · {preview.routes} 路由 ·{' '}
                  {preview.balancers} LB
                </p>
              </div>
            </div>

            {kvBusy && (
              <div className="flex items-center gap-2 px-0.5 text-[12px] text-ink-mute">
                <Spinner size={13} /> 正在核对 Consul 里的现有内容…
              </div>
            )}
            {!kvBusy && kv?.found && (kvDrift || kvUnverified) && (
              <div className="grid gap-2 rounded-xl border border-[color-mix(in_srgb,var(--warn)_45%,transparent)] bg-warn-soft px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <IconAlert size={15} className="mt-0.5 shrink-0 text-warn" />
                  <div className="min-w-0 text-[12.5px] leading-relaxed text-ink">
                    <p className="font-medium text-warn">
                      {kvDrift ? 'Consul 里已有一份不同的配置' : '浏览器里无法核对 Consul 现状'}
                    </p>
                    <p className="mt-0.5 text-ink-soft">
                      {kvDrift
                        ? `当前 KV 内容与本次预览不一致（ModifyIndex ${kv.modifyIndex ?? '—'}），确认发布会`
                        : `当前 KV 里已有内容（ModifyIndex ${kv.modifyIndex ?? '—'}），但浏览器算不出摘要、无法确认是否一致；发布会`}
                      <b>直接覆盖</b>它。如果它是手工写入或从别处导入的，请先关闭弹窗，用「导入」
                      把它纳管，或先用「导出」留一份备份。
                    </p>
                  </div>
                </div>
                <label className="flex cursor-pointer items-start gap-2 pl-[23px]">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-[var(--warn)]"
                    checked={overwriteOk}
                    onChange={(e) => setOverwriteOk(e.target.checked)}
                  />
                  <span className="text-[12px] leading-relaxed text-ink">
                    我已确认要覆盖 Consul 里的现有配置。
                  </span>
                </label>
              </div>
            )}
            {!kvBusy && kv?.found && !kvDrift && kvChecksum && (
              <div className="flex items-start gap-2 rounded-xl border border-line bg-surface-sunken px-3 py-2.5 text-[12px] text-ink-soft">
                <IconCheck size={14} className="mt-0.5 shrink-0 text-ok" />
                已核对：Consul 里的内容与本次预览一致，发布不会改变线上配置内容。
              </div>
            )}
            {!kvBusy && kv === null && !kvChecksum && (
              <div className="flex items-start gap-2 px-0.5 text-[11.5px] leading-relaxed text-ink-mute">
                <IconInfo size={13} className="mt-[2px] shrink-0" />
                没能读取 Consul 现状；发布时服务端仍会回读并核对，若线上有不同内容会给出告警。
              </div>
            )}

            {needConfirm ? (
              <>
                <StructuralBanner text={structural!} />
                <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--warn)_38%,transparent)] bg-warn-soft px-3 py-2.5">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-[var(--warn)]"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  <span className="text-[12.5px] leading-relaxed text-ink">
                    我确认本次发布会重启网关，期间在途请求会断。
                  </span>
                </label>
              </>
            ) : structureUnknown ? (
              <div className="flex items-start gap-2 rounded-xl border border-line bg-warn-soft px-3 py-2.5 text-[12.5px] text-ink-soft">
                <IconAlert size={15} className="mt-0.5 shrink-0 text-warn" />
                库里没有可对比的上一版，无法判断是否会触发重启；这次会覆盖现有 KV，
                监听地址、监听器或负载均衡结构可能变化，请按结构变更对待。
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-xl border border-line bg-surface-sunken px-3 py-2.5 text-[12.5px] text-ink-soft">
                <IconCheck size={15} className="mt-0.5 shrink-0 text-ok" />
                本次变更不涉及启动期资源，网关会热更新，不需要重启。
              </div>
            )}

            <WarningList warnings={preview.warnings} />

            <div className="grid gap-1.5">
              <label className="text-[12px] text-ink-soft" htmlFor="publish-remark">
                发布备注（可选）
              </label>
              <textarea
                id="publish-remark"
                className="input min-h-[56px] resize-y"
                rows={2}
                maxLength={200}
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                placeholder="例如：合并 consul 的 /v1 路由，改由 html-replace 改写"
              />
              <span className="text-[11px] leading-relaxed text-ink-mute">
                {remark.length}/200 · 会记进发布历史，回看时不用只靠 diff 猜这次改了什么
              </span>
            </div>

            <label className="flex cursor-pointer items-start gap-2 px-0.5">
              <input
                type="checkbox"
                className="mt-0.5 accent-[var(--brand)]"
                checked={force}
                onChange={(e) => setForce(e.target.checked)}
              />
              <span className="text-[12px] leading-relaxed text-ink-soft">
                内容与线上版本一致时也强制推送
                <span className="block text-[11.5px] text-ink-mute">
                  只在「KV 被手工改过、要按库里的配置盖回去」时才需要。
                </span>
              </span>
            </label>
          </>
        )}

        {error && (
          <div className="rounded-xl border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-danger-soft px-3 py-2.5 text-[12.5px] leading-relaxed text-danger">
            {error}
          </div>
        )}
        {serverDrift && (
          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--warn)_45%,transparent)] bg-warn-soft px-3 py-2.5">
            <input
              type="checkbox"
              className="mt-0.5 accent-[var(--warn)]"
              checked={serverDriftOk}
              onChange={(e) => setServerDriftOk(e.target.checked)}
            />
            <span className="text-[12.5px] leading-relaxed text-ink">
              我已确认服务端读到的 KV 有手工改动，本次按库里的配置覆盖。
              <span className="mt-0.5 block text-ink-soft">
                更安全的做法是先把 KV 改动同步回数据库，再走正常发布。
              </span>
            </span>
          </label>
        )}
      </div>
    </Modal>
  )
}

/** 发布 / 回滚结果回执 */
export function ResultDialog({
  open,
  onClose,
  title,
  result,
  gatewayId,
}: {
  open: boolean
  onClose: () => void
  title: string
  result?: PublishResult | null
  /** 有值时展示「生效情况」面板：发布只代表 KV 写成功，这里才回答生没生效 */
  gatewayId?: string
}) {
  if (!result) return null
  return (
    <Modal
      open={open}
      onClose={onClose}
      width={560}
      title={title}
      footer={
        <button className="btn btn-primary" onClick={onClose}>
          知道了
        </button>
      }
    >
      <div className="grid gap-3">
        <div className="flex items-center gap-2">
          {result.skipped ? (
            <Badge tone="mute">未重复推送</Badge>
          ) : (
            <Badge tone="ok">已写入 KV</Badge>
          )}
          <Badge tone="brand">v{result.version}</Badge>
          <span className="mono text-[11px] text-ink-mute">{shortChecksum(result.checksum)}</span>
        </div>

        <dl className="grid grid-cols-[88px_1fr] gap-y-1.5 rounded-xl border border-line bg-surface-sunken px-3 py-2.5 text-[12px]">
          <dt className="text-ink-mute">KV key</dt>
          <dd className="mono break-all text-ink">{result.consulKey}</dd>
          <dt className="text-ink-mute">ModifyIndex</dt>
          <dd className="mono text-ink">
            {result.modifyIndex ?? '—'}
            <span className="ml-1.5 font-sans text-[11px] text-ink-mute">
              （回读到的真实索引）
            </span>
          </dd>
          <dt className="text-ink-mute">发布时间</dt>
          <dd className="text-ink">{formatMs(Date.now())}</dd>
        </dl>

        {result.structuralChange && <StructuralBanner text={result.structuralChange} />}

        {result.warnings.length > 0 && <WarningList warnings={result.warnings} />}

        {gatewayId && (
          <ReceiptsPanel gatewayId={gatewayId} refreshKey={`${result.releaseId}-${result.version}`} />
        )}

        <div className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-mute">
          <IconInfo size={13} className="mt-[2px] shrink-0" />
          <p className="min-w-0">
            写入 KV 只代表 Consul 收下了。真正生效与否看上面的「生效情况」——那是各副本
            自己写回的回执，比任何推测都准。
          </p>
        </div>
      </div>
    </Modal>
  )
}
