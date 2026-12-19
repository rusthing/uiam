/**
 * 账号分区：只展示「我是谁」，所有修改都回个人中心。
 *
 * 设置页原来内嵌了一份「我的应用凭证」，和个人中心的应用凭证是两套 UI 两套
 * 逻辑。这里收敛成一个入口：身份卡给上下文，四行跳到个人中心对应标签。
 */
import { APP_MAP, useRegistryVersion } from '../meta'
import { useToast } from '../../components/Toast'
import { useShellActions } from '../../shell/state'
import type { AdmMe } from '../../lib/profile'
import { ArrowIcon } from './icons'

function initialOf(me: AdmMe | null): string {
  const label = me?.user?.nickName || me?.user?.name || '?'
  return Array.from(label.trim())[0] ?? '?'
}

const ENTRIES: { tab: string; label: string; desc: string }[] = [
  { tab: 'account', label: '账号资料', desc: '昵称、头像、手机号与邮箱' },
  { tab: 'security', label: '登录口令与安全', desc: '改登录口令、审核口令' },
  { tab: 'access', label: '角色与权限', desc: '我有哪些角色、能做什么' },
  { tab: 'credentials', label: '我的应用凭证', desc: '各应用的个人账号与密钥' },
]

export function AccountSection({
  me,
  loading,
  error,
}: {
  me: AdmMe | null
  loading: boolean
  error: string
}) {
  const { openApp } = useShellActions()
  const toast = useToast()
  // 目录生效时 APP_MAP 会原地重建，订阅版本号才拿得到新引用
  useRegistryVersion()

  const openProfile = (tab: string) => {
    // openApp 对未授权的应用会静默返回，这里补一句解释，避免「点了没反应」
    if (!APP_MAP['profile']) {
      toast.info('个人中心还没有授权给当前账号，请联系管理员在角色里添加')
      return
    }
    openApp('profile', tab)
  }

  return (
    <>
      <section className="settings-block" data-setting="account.identity">
        <div className="settings-block-head">
          <h3>当前身份</h3>
          <p>账号与角色由 adm 统一维护；设置页不修改身份信息。</p>
        </div>

        {loading ? (
          <div className="settings-identity settings-identity-skeleton" aria-busy="true">
            <span className="settings-avatar" />
            <div>
              <div className="settings-skeleton-line" style={{ width: 140 }} />
              <div className="settings-skeleton-line" style={{ width: 96 }} />
            </div>
          </div>
        ) : error ? (
          <div className="settings-banner" role="alert">
            读取账号信息失败：{error}。可以到个人中心重试，或确认 adm 服务是否可达。
          </div>
        ) : (
          <div className="settings-identity">
            <span className="settings-avatar" aria-hidden="true">
              {initialOf(me)}
            </span>
            <div className="settings-identity-main">
              <b>{me?.user?.nickName || me?.user?.name || '未命名账号'}</b>
              <span className="settings-identity-meta">
                {me?.user?.mobile || me?.user?.email || '未绑定手机号与邮箱'}
              </span>
              <div className="settings-chips">
                {(me?.roles ?? []).length === 0 ? (
                  <span className="settings-chip">无角色</span>
                ) : (
                  (me?.roles ?? []).map((role) => (
                    <span key={role.id} className="settings-chip">
                      {role.name}
                    </span>
                  ))
                )}
              </div>
            </div>
            <div className="settings-identity-side">
              <b>{(me?.permUrns ?? []).length}</b>
              <span>项权限</span>
            </div>
          </div>
        )}
      </section>

      <section className="settings-block" data-setting="account.entries">
        <div className="settings-block-head">
          <h3>到个人中心维护</h3>
          <p>这些内容需要审核或双人确认，统一在个人中心办理，设置页只做入口。</p>
        </div>
        <ul className="settings-entries">
          {ENTRIES.map((entry) => (
            <li key={entry.tab}>
              <button type="button" className="settings-entry" onClick={() => openProfile(entry.tab)}>
                <span className="settings-entry-main">
                  <b>{entry.label}</b>
                  <span>{entry.desc}</span>
                </span>
                <ArrowIcon />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
