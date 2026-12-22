/**
 * 网关明确报告应用认证失败时的就地恢复面板。
 *
 * 浏览器无法读取跨源/被 frame 的上游 401，因此只接受网关桥接脚本明确发出的
 * 原因码和同源控制路径。这里不猜测 iframe 的登录页，也不自动重复提交。
 */
import { useEffect, useRef, useState } from 'react'
import { myAppAccessApi } from '../lib/api'
import { verifyAndLock } from '../lib/session-lock'
import { authHeaders } from '../lib/auth-core'
import { openInNewPage } from './standalone'
import type { AppMeta } from './meta'
import {
  personalBaselineFromStatus,
  type CredentialBaseline,
} from '../lib/appAccessWriteContract'

const REASON_TEXT: Record<string, string> = {
  credential_unavailable: '没有可用凭证，或凭证服务暂时不可用。',
  upstream_login_failed: '网关未能完成上游登录；凭证错误、账号锁定或验证码都可能导致此结果。',
  upstream_unauthorized: '上游拒绝了当前凭证或会话。',
  upstream_forbidden: '当前凭证已通过认证，但没有访问该页面的权限。',
  adapter_invalid: '该应用的认证方式或非敏感参数配置无效。',
  unauthenticated: '桌面登录状态已失效，请重新登录后再试。',
}

export function AppAuthRecovery({
  app,
  reason,
  refreshUrl,
  sharedUrl,
  onRetry,
  onClose,
}: {
  app: AppMeta
  reason?: string
  refreshUrl?: string
  sharedUrl?: string
  onRetry: () => void
  onClose: () => void
}) {
  const canPersonal = Boolean(app.personalEnabled && app.appDbId)
  const [username, setUsername] = useState('')
  const [secret, setSecret] = useState('')
  const [configured, setConfigured] = useState(app.personalConfigured === true)
  const [statusAppId, setStatusAppId] = useState('')
  const [credentialBaseline, setCredentialBaseline] = useState<CredentialBaseline | null>(null)
  const [loading, setLoading] = useState(canPersonal)
  const [saving, setSaving] = useState(false)
  const [switchingShared, setSwitchingShared] = useState(false)
  const [error, setError] = useState('')
  const appEpochRef = useRef(0)

  useEffect(() => {
    const epoch = ++appEpochRef.current
    let cancelled = false
    setStatusAppId('')
    setCredentialBaseline(null)
    setUsername('')
    setSecret('')
    setConfigured(app.personalConfigured === true)
    setError('')
    setSaving(false)
    setSwitchingShared(false)
    if (!canPersonal || !app.id) {
      setLoading(false)
      return () => {
        cancelled = true
        if (appEpochRef.current === epoch) appEpochRef.current += 1
      }
    }
    setLoading(true)
    myAppAccessApi
      .status(app.id)
      .then((status) => {
        if (
          cancelled ||
          status.appCode !== app.id ||
          (app.appDbId && status.appId !== app.appDbId)
        ) {
          return
        }
        setConfigured(status.personalConfigured)
        setStatusAppId(status.appId)
        setUsername(status.personalUsername ?? '')
        setCredentialBaseline(personalBaselineFromStatus(status))
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : '读取凭证状态失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      if (appEpochRef.current === epoch) appEpochRef.current += 1
    }
  }, [app.id, app.appDbId, canPersonal])

  const callControl = async (path: string, action: string) => {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'include',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: '{}',
    })
    if (response.status === 401) {
      await verifyAndLock(`应用认证控制接口返回 401：${app.id}`)
      throw new Error('登录状态已失效')
    }
    if (!response.ok) {
      throw new Error(`${action}失败（HTTP ${response.status}），请检查应用策略或稍后重试`)
    }
  }

  const save = async () => {
    if (!app.appDbId) return
    if (statusAppId !== app.appDbId) {
      setError('应用已变化或状态尚未重新读取，请等待刷新后再保存；本次未写入。')
      return
    }
    if (!credentialBaseline) {
      setError('当前 adm 版本未返回写入基线，请刷新页面并确认所有后端副本已升级；本次未写入。')
      return
    }
    if (!configured && !secret) {
      setError('请输入密码或 token')
      return
    }
    const operationEpoch = appEpochRef.current
    const operationAppCode = app.id
    const operationAppId = app.appDbId
    setSaving(true)
    setError('')
    try {
      await myAppAccessApi.save(operationAppId, {
        username: username.trim() || null,
        secret: secret || undefined,
        expectedCredentialId: credentialBaseline.id,
        expectedCredentialVersion: credentialBaseline.version,
      })
      if (appEpochRef.current !== operationEpoch) return
      setSecret('')
      // 主动淘汰网关内可能仍有效的旧解析/上游会话，再重载一次。
      if (refreshUrl) {
        try {
          await callControl(refreshUrl, '刷新凭证缓存')
        } catch (cause) {
          // adm 的策略版本也会使缓存自然失效；这里不阻断用户重试。
          console.warn('刷新应用凭证缓存失败', cause)
        }
      }
      if (appEpochRef.current === operationEpoch) onRetry()
    } catch (cause) {
      if (appEpochRef.current !== operationEpoch) return
      if (cause instanceof Error && cause.message.includes('凭证已被其他操作修改')) {
        try {
          const status = await myAppAccessApi.status(operationAppCode)
          if (
            appEpochRef.current !== operationEpoch ||
            status.appCode !== operationAppCode ||
            status.appId !== operationAppId
          ) {
            return
          }
          setConfigured(status.personalConfigured)
          setStatusAppId(status.appId)
          // 冲突刷新只更新基线，保留用户已输入的用户名/密码草稿。
          setCredentialBaseline(personalBaselineFromStatus(status))
        } catch {
          // 保留原始冲突提示；用户可关闭面板后重新打开以刷新状态。
        }
      }
      if (appEpochRef.current === operationEpoch) {
        setError(cause instanceof Error ? cause.message : '保存失败')
      }
    } finally {
      if (appEpochRef.current === operationEpoch) setSaving(false)
    }
  }

  const useShared = async () => {
    if (!sharedUrl) return
    const operationEpoch = appEpochRef.current
    setSwitchingShared(true)
    setError('')
    try {
      await callControl(sharedUrl, '切换共享凭证')
      if (appEpochRef.current === operationEpoch) onRetry()
    } catch (cause) {
      if (appEpochRef.current === operationEpoch) {
        setError(cause instanceof Error ? cause.message : '无法切换共享凭证')
      }
    } finally {
      if (appEpochRef.current === operationEpoch) setSwitchingShared(false)
    }
  }

  const openStandalone = () => {
    const page = openInNewPage(app)
    if (page.result === 'blocked') {
      setError('浏览器阻止了新标签页，请允许弹出窗口后重试')
    } else if (page.result === 'unsupported') {
      setError('该应用没有可独立打开的地址')
    } else {
      // 这里是错误恢复页，没有桌面窗口要退场，直接把目标页放出来
      page.reveal()
    }
  }

  const busy = saving || switchingShared
  const reasonText = reason ? REASON_TEXT[reason] : undefined
  const canUseShared = Boolean(app.allowSharedFallback && app.sharedConfigured && sharedUrl)

  return (
    <div className="app-auth-recovery" role="alert">
      <div className="app-auth-recovery-card">
        <div className="app-auth-recovery-title">应用登录未完成</div>
        <p className="app-auth-recovery-text">
          {reasonText || '网关未能用当前凭证完成上游登录。'}
          系统不会自动重复提交请求；保存新凭证或重试后只重新加载一次页面。
        </p>

        {loading ? <p className="hint">读取个人凭证状态…</p> : null}
        {error ? <p className="app-auth-recovery-error">{error}</p> : null}

        {!loading && canPersonal ? (
          <div className="app-auth-recovery-form">
            <label className="field">
              <span className="label">用户名（可选）</span>
              <input
                className="input"
                value={username}
                autoComplete="off"
                disabled={busy}
                onChange={(event) => setUsername(event.target.value)}
              />
            </label>
            <label className="field">
              <span className="label">密码 / Token</span>
              <input
                className="input"
                type="password"
                value={secret}
                autoComplete="new-password"
                disabled={busy}
                placeholder={configured ? '留空保留原秘密；输入新值替换' : '输入密码或 token'}
                onChange={(event) => setSecret(event.target.value)}
              />
            </label>
          </div>
        ) : null}

        {canPersonal && !loading && !credentialBaseline ? (
          <p className="hint" role="alert" style={{ marginBottom: 0 }}>
            当前 adm 版本未返回写入基线，已阻止保存；请刷新页面并确认所有后端副本已升级。
          </p>
        ) : null}

        <div className="app-auth-recovery-actions">
          {canPersonal ? (
            <button
              className="btn btn-primary btn-sm"
              disabled={busy || loading || !credentialBaseline}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : configured ? '保存并重试' : '保存凭证并重试'}
            </button>
          ) : (
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={onRetry}>
              重新加载
            </button>
          )}
          {canUseShared ? (
            <button className="btn btn-sm" disabled={busy} onClick={() => void useShared()}>
              {switchingShared ? '切换中…' : '使用共享凭证'}
            </button>
          ) : null}
          <button className="btn btn-sm" disabled={busy} onClick={onRetry}>
            仅重试
          </button>
          <button className="btn btn-sm" disabled={busy} onClick={openStandalone}>
            新标签页打开
          </button>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onClose}>
            返回应用
          </button>
        </div>
        {!canPersonal && app.sharedEnabled ? (
          <p className="hint" style={{ marginBottom: 0 }}>
            该应用未开放个人凭证。共享账号失效时请联系管理员更新；也可以尝试在新标签页手动登录。
          </p>
        ) : null}
      </div>
    </div>
  )
}
