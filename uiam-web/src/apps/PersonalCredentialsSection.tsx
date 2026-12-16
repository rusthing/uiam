/**
 * 个人应用凭证：列出开放个人入口的应用，以及虽关闭入口但本人仍有遗留凭证的应用。
 *
 * 秘密输入后只提交一次，任何读取都不回显；留空保存表示保留原秘密。
 * 这里不做“连接测试”按钮，因为各上游协议适配器完成前无法给出真实结果。
 */
import { useEffect, useId, useRef, useState } from 'react'
import {
  myAppAccessApi,
  type MyAppAccessStatus,
  type MyLegacyCredential,
} from '../lib/api'
import { useDirectory } from './directory'
import { useToast } from '../components/Toast'
import {
  createLatestRequestGuard,
  credentialStatusMatchesSelection,
  directoryCredentialSignature,
  legacyCredentialsOutsideDirectory,
} from './credentialSelection'
import {
  personalBaselineFromStatus,
  type CredentialBaseline,
} from '../lib/appAccessWriteContract'

export function PersonalCredentialsSection({
  onBusyChange,
}: {
  onBusyChange?: (busy: boolean) => void
}) {
  const directory = useDirectory()
  const toast = useToast()
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const appSelectId = `my-app-access-app-${formId}`
  const usernameInputId = `my-app-access-username-${formId}`
  const secretInputId = `my-app-access-secret-${formId}`
  const apps = directory.rows.filter((row) => row.personalEnabled || row.personalConfigured)
  const [appCode, setAppCode] = useState('')
  const [status, setStatus] = useState<MyAppAccessStatus | null>(null)
  const [baseline, setBaseline] = useState<CredentialBaseline | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [username, setUsername] = useState('')
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [legacy, setLegacy] = useState<MyLegacyCredential[]>([])
  const [legacyLoading, setLegacyLoading] = useState(false)
  const [legacyError, setLegacyError] = useState('')
  const [legacyRemovingId, setLegacyRemovingId] = useState('')
  const [legacyConfirmId, setLegacyConfirmId] = useState('')
  const mountedRef = useRef(true)
  const requestGuardRef = useRef(createLatestRequestGuard())
  const legacyGuardRef = useRef(createLatestRequestGuard())
  const selectionRef = useRef<{ code: string; appId?: string; available: boolean }>({
    code: '',
    available: false,
  })
  const busy = saving || removing || Boolean(legacyRemovingId)
  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const selectedApp = apps.find((app) => app.code === appCode)
  selectionRef.current = {
    code: appCode,
    appId: selectedApp?.appId,
    available: Boolean(selectedApp),
  }

  const selectionMatches = (
    candidate?: MyAppAccessStatus | null,
  ): candidate is MyAppAccessStatus =>
    credentialStatusMatchesSelection(selectionRef.current, candidate)

  useEffect(() => {
    if (apps.length === 0) {
      if (appCode) {
        requestGuardRef.current.begin()
        setStatus(null)
        setBaseline(null)
      }
      setAppCode('')
      return
    }
    if (!apps.some((app) => app.code === appCode)) setAppCode(apps[0].code)
  }, [apps, appCode])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestGuardRef.current.begin()
      legacyGuardRef.current.begin()
    }
  }, [])

  const load = async (code: string) => {
    if (!code || !mountedRef.current) return
    const requestId = requestGuardRef.current.begin()
    setLoading(true)
    setLoadError('')
    try {
      const next = await myAppAccessApi.status(code)
      if (!requestGuardRef.current.isLatest(requestId) || !selectionMatches(next)) return
      setStatus(next)
      setBaseline(personalBaselineFromStatus(next))
      setUsername(next.personalUsername ?? '')
      setSecret('')
      setConfirmRemove(false)
    } catch (error) {
      if (!requestGuardRef.current.isLatest(requestId)) return
      setStatus(null)
      setLoadError(error instanceof Error ? error.message : '读取个人凭证状态失败')
    } finally {
      if (requestGuardRef.current.isLatest(requestId)) setLoading(false)
    }
  }

  const loadLegacy = async () => {
    if (!mountedRef.current) return
    const requestId = legacyGuardRef.current.begin()
    setLegacyLoading(true)
    setLegacyError('')
    try {
      const next = await myAppAccessApi.legacy()
      if (!legacyGuardRef.current.isLatest(requestId)) return
      setLegacy(next)
    } catch (error) {
      if (!legacyGuardRef.current.isLatest(requestId)) return
      setLegacyError(error instanceof Error ? error.message : '读取遗留凭证失败')
    } finally {
      if (legacyGuardRef.current.isLatest(requestId)) setLegacyLoading(false)
    }
  }

  const selectedAppId = selectedApp?.appId ?? ''
  const directorySignature = directoryCredentialSignature(apps)

  useEffect(() => {
    if (appCode) void load(appCode)
    // code 相同但 appId 改变也可能是另一行应用，必须重新读取并作废旧状态。
    // 保存后的刷新由 save/remove 显式调用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appCode, selectedAppId])

  useEffect(() => {
    void loadLegacy()
    // 同数量替换、授权撤销和个人配置状态变化也必须刷新；删除/冲突会显式刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directorySignature])

  const removeLegacy = async (row: MyLegacyCredential) => {
    setLegacyRemovingId(row.personalCredentialId)
    setLegacyError('')
    try {
      await myAppAccessApi.remove(row.appId, {
        credentialId: row.personalCredentialId,
        credentialVersion: row.personalCredentialVersion,
      })
      if (!mountedRef.current) return
      toast.success(`已删除 ${row.appName} 的个人凭证`)
      setLegacyConfirmId('')
      await loadLegacy()
    } catch (error) {
      if (!mountedRef.current) return
      toast.error(error instanceof Error ? error.message : '删除遗留凭证失败')
      // 冲突后重新取基线，不清除其他输入或删除确认状态。
      await loadLegacy()
    } finally {
      if (mountedRef.current) setLegacyRemovingId('')
    }
  }

  const legacyOnly = legacyCredentialsOutsideDirectory(legacy, apps)
  const legacySection = (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
      <div className="sec-label">不可用应用的遗留凭证</div>
      <p className="hint" style={{ marginTop: 0 }}>
        应用停用、授权撤销或不在当前目录时，仍可在这里重新读取删除基线并清理本人秘密；此区域不会返回共享账号信息。
      </p>
      {legacyLoading ? <p className="hint">正在检查遗留凭证…</p> : null}
      {legacyError ? (
        <p className="hint" role="alert" style={{ color: 'var(--danger)' }}>{legacyError}</p>
      ) : null}
      {!legacyLoading && !legacyError && legacyOnly.length === 0 ? (
        <p className="hint">没有需要单独清理的遗留凭证。</p>
      ) : null}
      <div style={{ display: 'grid', gap: 8 }}>
        {legacyOnly.map((row) => (
          <div
            key={row.personalCredentialId}
            style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}
          >
            <span style={{ minWidth: 180 }}>{row.appName} · {row.appCode}</span>
            {legacyConfirmId !== row.personalCredentialId ? (
              <button
                className="btn btn-sm"
                disabled={Boolean(legacyRemovingId)}
                onClick={() => setLegacyConfirmId(row.personalCredentialId)}
              >
                删除本人凭证
              </button>
            ) : (
              <>
                <button
                  className="btn btn-sm"
                  disabled={Boolean(legacyRemovingId)}
                  onClick={() => void removeLegacy(row)}
                >
                  {legacyRemovingId === row.personalCredentialId ? '删除中…' : '确认删除'}
                </button>
                <button
                  className="btn btn-sm"
                  disabled={Boolean(legacyRemovingId)}
                  onClick={() => setLegacyConfirmId('')}
                >
                  取消
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  )

  if (directory.status !== 'ready' || apps.length === 0) {
    return (
      <>
        <div className="sec-label">我的应用凭证</div>
        <p className="hint" style={{ marginTop: 0 }}>
          当前目录没有开放个人凭证的应用。需要单独登录的工具由管理员统一配置共享凭证，或稍后在此处填写。
        </p>
        {legacySection}
      </>
    )
  }

  const save = async () => {
    if (!selectionMatches(status)) {
      toast.error('应用已切换或授权已变化，请重新读取当前应用后再保存')
      return
    }
    if (!baseline) {
      toast.error('当前 adm 版本未返回写入基线，请刷新页面并确认所有后端副本已升级；本次未写入。')
      return
    }
    if (!status.personalConfigured && !secret) {
      toast.error('首次保存请输入密码或 token')
      return
    }
    const operationAppCode = status.appCode
    setSaving(true)
    try {
      await myAppAccessApi.save(status.appId, {
        username: username.trim() || null,
        secret: secret || undefined,
        expectedCredentialId: baseline.id,
        expectedCredentialVersion: baseline.version,
      })
      if (!mountedRef.current) return
      toast.success('个人凭证已保存，打开应用时将优先使用你本人的凭证')
      if (selectionMatches(status)) await load(operationAppCode)
    } catch (error) {
      if (!mountedRef.current) return
      if (error instanceof Error && error.message.includes('凭证已被其他操作修改')) {
        try {
          if (!selectionMatches(status)) return
          const next = await myAppAccessApi.status(operationAppCode)
          if (!mountedRef.current) return
          if (selectionMatches(next)) {
            setStatus(next)
            setBaseline(personalBaselineFromStatus(next))
          }
        } catch {
          // 保留草稿与原始冲突提示；下次打开面板可重新读取。
        }
      }
      if (mountedRef.current) {
        toast.error(error instanceof Error ? error.message : '保存个人凭证失败')
      }
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const remove = async () => {
    if (!selectionMatches(status)) {
      toast.error('应用已切换或授权已变化，请重新读取当前应用后再删除')
      return
    }
    if (!baseline) {
      toast.error('当前 adm 版本未返回写入基线，请刷新页面并确认所有后端副本已升级；本次未删除。')
      return
    }
    const operationAppCode = status.appCode
    setRemoving(true)
    try {
      await myAppAccessApi.remove(status.appId, {
        credentialId: baseline.id,
        credentialVersion: baseline.version,
      })
      if (!mountedRef.current) return
      toast.success('个人凭证已删除')
      if (selectionMatches(status)) await load(operationAppCode)
      if (mountedRef.current) await loadLegacy()
    } catch (error) {
      if (!mountedRef.current) return
      if (error instanceof Error && error.message.includes('凭证已被其他操作修改')) {
        try {
          if (selectionMatches(status)) {
            const next = await myAppAccessApi.status(operationAppCode)
            if (!mountedRef.current) return
            if (selectionMatches(next)) {
              setStatus(next)
              setBaseline(personalBaselineFromStatus(next))
            }
          }
          if (mountedRef.current) await loadLegacy()
        } catch {
          // 保留原始错误与确认状态，用户可取消后重新打开。
        }
      }
      if (mountedRef.current) {
        toast.error(error instanceof Error ? error.message : '删除个人凭证失败')
      }
    } finally {
      if (mountedRef.current) setRemoving(false)
    }
  }

  return (
    <div className="my-app-credentials">
      <div className="sec-label">我的应用凭证</div>
      <p className="hint" style={{ marginTop: 0, marginBottom: 8 }}>
        仅用于桌面内对应应用的自动登录。密码/token 加密保存，不会回显；留空再次保存表示保留原值。
        个人凭证优先于共享凭证，删除后按应用策略决定是否使用共享凭证。
      </p>
      <div className="field" style={{ maxWidth: 460 }}>
        <label className="label" htmlFor={appSelectId}>
          应用
        </label>
        <select
          id={appSelectId}
          className="input"
          value={appCode}
          disabled={loading || saving || removing}
          onChange={(event) => setAppCode(event.target.value)}
        >
          {apps.map((app) => (
            <option key={app.code} value={app.code}>
              {app.name} · {app.code}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <p className="hint">读取中…</p>
      ) : loadError ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ color: 'var(--danger)' }}>{loadError}</span>
          <button className="btn btn-sm" onClick={() => void load(appCode)}>
            重试
          </button>
        </div>
      ) : status ? (
        <div style={{ maxWidth: 460, display: 'grid', gap: 10 }}>
          {!status.personalEnabled && status.personalConfigured ? (
            <div className="hint" role="status">
              管理员已关闭该应用的个人凭证入口。为避免遗留秘密，当前仅允许删除已有凭证。
            </div>
          ) : null}
          <div className="hint">
            当前状态：{status.personalConfigured ? '已配置个人凭证' : '未配置个人凭证'}
            {status.personalConfigured && status.personalUsername
              ? `（${status.personalUsername}）`
              : ''}
            {status.sharedConfigured
              ? status.allowSharedFallback
                ? '；允许使用共享凭证，个人失效时可按策略回退'
                : '；管理员已提供共享凭证，但个人失效后不自动回退'
              : status.sharedEnabled
                ? '；共享凭证尚未配置'
                : '；未开放共享凭证'}
          </div>
          {status.personalLastTestMessage && (
            <div className="hint">最近测试：{status.personalLastTestMessage}</div>
          )}
          {status.personalEnabled ? (
            <>
              <div className="field">
                <label className="label" htmlFor={usernameInputId}>
                  用户名（可选）
                </label>
                <input
                  id={usernameInputId}
                  className="input"
                  value={username}
                  autoComplete="off"
                  disabled={saving || removing}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="上游登录账号；Token 类应用可留空"
                />
              </div>
              <div className="field">
                <label className="label" htmlFor={secretInputId}>
                  密码 / Token
                </label>
                <input
                  id={secretInputId}
                  className="input"
                  type="password"
                  value={secret}
                  autoComplete="new-password"
                  disabled={saving || removing}
                  onChange={(event) => setSecret(event.target.value)}
                  placeholder={status.personalConfigured ? '••••••••（留空保留原值）' : '输入密码或 token'}
                />
              </div>
            </>
          ) : null}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {status.personalEnabled ? (
              <button className="btn btn-primary btn-sm" disabled={saving || removing} onClick={() => void save()}>
                {saving ? '保存中…' : '保存我的凭证'}
              </button>
            ) : null}
            {status.personalConfigured && !confirmRemove && (
              <button
                className="btn btn-sm"
                disabled={saving || removing}
                onClick={() => setConfirmRemove(true)}
              >
                删除我的凭证
              </button>
            )}
            {confirmRemove && (
              <>
                <button
                  className="btn btn-sm"
                  disabled={removing || saving}
                  onClick={() => void remove()}
                >
                  {removing ? '删除中…' : '确认删除'}
                </button>
                <button
                  className="btn btn-sm"
                  disabled={removing || saving}
                  onClick={() => setConfirmRemove(false)}
                >
                  取消
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}
      {legacySection}
    </div>
  )
}
