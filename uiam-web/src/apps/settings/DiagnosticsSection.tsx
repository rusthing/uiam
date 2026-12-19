/**
 * 诊断分区：排障时最先要看的四件事——应用目录、偏好存储、审计身份、窗口。
 *
 * 这些信息默认折叠进独立分区，而不是和外观混在一列：正常用户不需要看到
 * `X-User-Id`，但排查「为什么我看不到应用」「为什么这条记录的操作人不对」时，
 * 第一句话就得靠它。
 */
import { useMemo } from 'react'
import { getOperatorId, setOperatorId } from '../../lib/api'
import { readSession } from '../../lib/auth-core'
import { PREF_KEYS, preferencesBackend, readPref } from '../../lib/preferences'
import { APP_MAP, useRegistryVersion } from '../meta'
import { DirectorySection } from '../DirectorySection'
import { useToast } from '../../components/Toast'
import { useShellActions } from '../../shell/state'
import { useWindowIds } from '../../shell/window-store'
import type { AdmMe } from '../../lib/profile'

function bytesOf(value: unknown): string {
  if (value === null || value === undefined) return '0 B'
  let text = ''
  try {
    text = JSON.stringify(value) ?? ''
  } catch {
    return '—'
  }
  const bytes = new TextEncoder().encode(text).length
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
}

export function DiagnosticsSection({
  me,
  loading,
  error,
}: {
  me: AdmMe | null
  loading: boolean
  error: string
}) {
  const toast = useToast()
  const { focusWin, closeWin } = useShellActions()
  const winIds = useWindowIds()
  useRegistryVersion()

  const session = readSession()
  const operator = getOperatorId()
  const backend = preferencesBackend()
  const mismatched = Boolean(session?.userId) && operator !== String(session?.userId)

  const prefs = useMemo(
    () => PREF_KEYS.map((key) => ({ key, size: bytesOf(readPref<unknown>(key, null)) })),
    // 打开诊断分区时读一次即可；偏好变化不频繁，重读靠切区
    [],
  )

  const copySummary = async () => {
    const summary = {
      operatorId: operator,
      sessionUserId: session?.userId ?? null,
      permissionUrns: me?.permUrns ?? null,
      preferences: backend,
      apps: winIds.map((id) => APP_MAP[id]?.name ?? id),
      userAgent: navigator.userAgent,
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(summary, null, 2))
      toast.success('诊断摘要已复制')
    } catch {
      toast.error('复制失败：浏览器没有授予剪贴板权限')
    }
  }

  return (
    <>
      <section className="settings-block" data-setting="diagnostics.directory">
        <div className="settings-block-head">
          <h3>应用目录</h3>
        </div>
        <DirectorySection showHeading={false} />
      </section>

      <section className="settings-block" data-setting="diagnostics.prefs">
        <div className="settings-block-head">
          <h3>偏好存储</h3>
          <p>
            当前写到 {backend.kind === 'remote' ? '配置中心' : '本机'}（
            <span className="mono">{backend.label}</span>）；远端不可达时读写退回本机。
          </p>
        </div>
        <ul className="settings-prefs">
          {prefs.map((row) => (
            <li key={row.key}>
              <span className="mono">{row.key}</span>
              <span className="settings-prefs-size">{row.size}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="settings-block" data-setting="diagnostics.identity">
        <div className="settings-block-head">
          <h3>审计身份</h3>
          <p>
            写接口必带 <span className="mono">X-User-Id</span>，服务端据此记
            <span className="mono"> creater_id / updater_id</span>。正常情况下它应当等于当前登录账号。
          </p>
        </div>
        <div className="settings-info">
          <div className="settings-info-row">
            <span>当前登录账号</span>
            <b>{loading ? '读取中…' : session?.userId ?? '未登录 / 免登录模式'}</b>
          </div>
          <div className="settings-info-row">
            <span>写接口携带</span>
            <b className={mismatched ? 'settings-warn-text' : undefined}>{operator}</b>
          </div>
          <div className="settings-info-row">
            <span>账号信息</span>
            <b>{error ? `读取失败：${error}` : me?.user?.name ?? (loading ? '读取中…' : '—')}</b>
          </div>
        </div>
        <div className="settings-row" style={{ marginTop: 10 }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!mismatched}
            onClick={() => {
              if (!session?.userId) return
              setOperatorId(String(session.userId))
              toast.success('已改为当前登录账号')
            }}
          >
            改为当前登录账号
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void copySummary()}>
            复制诊断摘要
          </button>
        </div>
        {mismatched && (
          <p className="hint settings-warn-text" style={{ marginBottom: 0 }}>
            两者不一致：现在写下的数据会记在 {operator} 名下，而不是当前登录账号。
          </p>
        )}
      </section>

      <section className="settings-block" data-setting="diagnostics.windows">
        <div className="settings-block-head">
          <h3>窗口</h3>
          <p>当前打开的窗口与对应的应用 code。排障时用来确认「是不是开了两扇同名窗」。</p>
        </div>
        {winIds.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            当前没有打开的窗口。
          </p>
        ) : (
          <ul className="settings-windows">
            {winIds.map((id) => (
              <li key={id}>
                <span>
                  {APP_MAP[id]?.name ?? '未知应用'} <span className="mono settings-muted">{id}</span>
                </span>
                <span className="settings-row" style={{ margin: 0 }}>
                  <button type="button" className="btn btn-sm" onClick={() => focusWin(id)}>
                    聚焦
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => closeWin(id)}>
                    关闭
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {winIds.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ marginTop: 10 }}
            onClick={() => winIds.forEach((id) => closeWin(id))}
          >
            全部关闭
          </button>
        )}
      </section>
    </>
  )
}
