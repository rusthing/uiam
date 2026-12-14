/**
 * 个人应用凭证：列出开放个人入口的应用，以及虽关闭入口但本人仍有遗留凭证的应用。
 *
 * 秘密输入后只提交一次，任何读取都不回显；留空保存表示保留原秘密。
 * 这里不做“连接测试”按钮，因为各上游协议适配器完成前无法给出真实结果。
 */
import { useEffect, useState } from 'react'
import { myAppAccessApi, type MyAppAccessStatus } from '../lib/api'
import { useDirectory } from './directory'
import { useToast } from '../components/Toast'

export function PersonalCredentialsSection() {
  const directory = useDirectory()
  const toast = useToast()
  const apps = directory.rows.filter((row) => row.personalEnabled || row.personalConfigured)
  const [appCode, setAppCode] = useState('')
  const [status, setStatus] = useState<MyAppAccessStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [username, setUsername] = useState('')
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

  useEffect(() => {
    if (apps.length === 0) {
      setAppCode('')
      return
    }
    if (!apps.some((app) => app.code === appCode)) setAppCode(apps[0].code)
  }, [apps, appCode])

  const load = async (code: string) => {
    if (!code) return
    setLoading(true)
    setLoadError('')
    try {
      const next = await myAppAccessApi.status(code)
      setStatus(next)
      setUsername(next.personalUsername ?? '')
      setSecret('')
      setConfirmRemove(false)
    } catch (error) {
      setStatus(null)
      setLoadError(error instanceof Error ? error.message : '读取个人凭证状态失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (appCode) void load(appCode)
    // 切换应用时重新读取；保存后的刷新由 save/remove 显式调用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appCode])

  if (directory.status !== 'ready' || apps.length === 0) {
    return (
      <>
        <div className="sec-label">我的应用凭证</div>
        <p className="hint" style={{ marginTop: 0 }}>
          当前没有开放个人凭证的应用。需要单独登录的工具由管理员统一配置共享凭证，或稍后在此处填写。
        </p>
      </>
    )
  }

  const save = async () => {
    if (!status) return
    if (!status.personalConfigured && !secret) {
      toast.error('首次保存请输入密码或 token')
      return
    }
    setSaving(true)
    try {
      await myAppAccessApi.save(status.appId, {
        username: username.trim() || null,
        secret: secret || undefined,
      })
      toast.success('个人凭证已保存，打开应用时将优先使用你本人的凭证')
      await load(appCode)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存个人凭证失败')
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!status) return
    setRemoving(true)
    try {
      await myAppAccessApi.remove(status.appId)
      toast.success('个人凭证已删除')
      await load(appCode)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除个人凭证失败')
    } finally {
      setRemoving(false)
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
        <label className="label" htmlFor="my-app-access-app">
          应用
        </label>
        <select
          id="my-app-access-app"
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
                <label className="label" htmlFor="my-app-access-username">
                  用户名（可选）
                </label>
                <input
                  id="my-app-access-username"
                  className="input"
                  value={username}
                  autoComplete="off"
                  disabled={saving || removing}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="上游登录账号；Token 类应用可留空"
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="my-app-access-secret">
                  密码 / Token
                </label>
                <input
                  id="my-app-access-secret"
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
    </div>
  )
}
