/**
 * 个人中心：独立的 uiam 内置应用。
 *
 * 以「人」为中心，而不是把后台的字段一张张摊开：
 *   我的账号    一张可编辑的个人名片：头像、昵称、联系方式，右侧是安全与角色摘要
 *   登录与安全  修改登录 / 审核 / 支付口令（可显隐、二次确认后果）＋ 本次登录信息
 *   角色与权限  角色与按功能分组的权限明细，默认展开第一组，可搜索
 *   应用凭证    复用 PersonalCredentialsSection
 *
 * 和旧版的差别：
 * - 不再拆「概览 / 资料」两页——首页就能改头像和昵称，不用先跳页；
 * - 去掉重复三处的初始口令告警、只用来跳 tab 的「常用入口」；
 * - 手机/邮箱留空不再被误解成解绑：只有点「解绑」并确认才会清除；
 * - 把 URN / SM3 / 会话吊销这类实现词换成用户看得懂的话。
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useAuth } from '../lib/auth-context'
import { sm3 } from '../lib/sm3'
import { formatMs } from '@/lib/format'
import { rememberLoginAccount } from '../lib/login-accounts'
import { profileApi, type AdmMe, type AdmProfilePerm, type AdmProfileUser } from '../lib/profile'
import { useToast } from '../components/Toast'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { TreeExpandControls } from '@/components/ui/tree-expand-controls'
import { cx } from '../components/ui'
import {
  IconAlert,
  IconCheck,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconEye,
  IconRefresh,
  IconUpload,
} from '../components/icons'
import { useShellRoutes } from '../shell/state'
import { PersonalCredentialsSection } from './PersonalCredentialsSection'
import './ProfileApp.css'

type TabId = 'account' | 'security' | 'access' | 'credentials'

/** 个人中心可自助修改的三套口令；登录口令改完要重新登录，另外两套不影响会话 */
type PwdKind = 'login' | 'audit' | 'pay'

interface TabDef {
  id: TabId
  label: string
  desc: string
  icon: ReactNode
}

function Svg({ children, size = 17 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

const IconCamera = (
  <Svg size={20}>
    <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.6h6.6l1 1.6h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5Z" />
    <circle cx="12" cy="12.5" r="3.2" />
  </Svg>
)

const IconEyeOff = (
  <Svg size={15}>
    <path d="M3 3l18 18" />
    <path d="M10.6 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a18.3 18.3 0 0 1-3.2 4.2M6.3 6.7A18.5 18.5 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 4.4-1" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </Svg>
)

const ICON_SEARCH = (
  <Svg size={14}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-3.8-3.8" />
  </Svg>
)

const TABS: TabDef[] = [
  {
    id: 'account',
    label: '我的账号',
    desc: '头像、昵称和联系方式，都可以在这里直接修改。',
    icon: (
      <Svg>
        <circle cx="12" cy="8.2" r="3.4" />
        <path d="M5 20a7 7 0 0 1 14 0" />
      </Svg>
    ),
  },
  {
    id: 'security',
    label: '登录与安全',
    desc: '修改登录、审核、支付三套口令，查看当前这次登录的信息。',
    icon: (
      <Svg>
        <rect x="5" y="10.5" width="14" height="9.5" rx="2.5" />
        <path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5" />
        <path d="M12 14.2v2.4" />
      </Svg>
    ),
  },
  {
    id: 'access',
    label: '角色与权限',
    desc: '当前账号拥有的角色，以及这些角色带来的权限。',
    icon: (
      <Svg>
        <path d="M12 3.2 19 6v5.3c0 4.5-2.9 7.9-7 9.2-4.1-1.3-7-4.7-7-9.2V6Z" />
        <path d="m9 11.8 2.1 2.1 4-4.2" />
      </Svg>
    ),
  },
  {
    id: 'credentials',
    label: '应用凭证',
    desc: '管理你在各个应用中使用的个人登录凭证。',
    icon: (
      <Svg>
        <circle cx="8" cy="15" r="3.8" />
        <path d="m11 12 8-8M16 7l3 3M18.5 4.5l3 3" />
      </Svg>
    ),
  },
]

/** 兼容旧的 `/profile` 与 `overview` 路由，都落到「我的账号」 */
function tabFromRoute(route?: string): TabId {
  const first = (route ?? '').replace(/^\/+/, '').split(/[/?#]/)[0]
  switch (first) {
    case 'security':
    case 'password':
      return 'security'
    case 'access':
    case 'roles':
    case 'perms':
      return 'access'
    case 'credentials':
    case 'apps':
      return 'credentials'
    default:
      return 'account'
  }
}

interface ProfileForm {
  nickName: string
  accountAvatar: string
  mobile: string
  email: string
  remark: string
}

interface ProfilePatch {
  nickName?: string | null
  accountAvatar?: string | null
  mobile?: string | null
  email?: string | null
  remark?: string | null
}

function formFromUser(user?: AdmProfileUser): ProfileForm {
  return {
    nickName: user?.nickName ?? '',
    accountAvatar: user?.accountAvatar ?? '',
    mobile: user?.mobile ?? '',
    email: user?.email ?? '',
    remark: user?.remark ?? '',
  }
}

function sessionExpiry(expireMs?: string | number | null): string {
  const n = Number(expireMs ?? 0)
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n > Date.now() + 365 * 86400000) return '长期有效'
  return formatMs(n)
}

function validateProfileField(field: 'mobile' | 'email', raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  if (field === 'mobile') return /^1\d{10}$/.test(value) ? '' : '请输入 11 位手机号'
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? '' : '邮箱格式不正确'
}

/**
 * 脏态与提交共用同一份差异计算：只有真的会提交的改动才算「有未保存的修改」。
 * 缺省 = 不修改，`null` = 清空；手机/邮箱留空不静默清空（解绑只走「解绑」确认）。
 */
function buildProfilePatch(form: ProfileForm, saved: ProfileForm): ProfilePatch {
  const patch: ProfilePatch = {}
  const nextNick = form.nickName.trim()
  if (nextNick !== saved.nickName.trim()) patch.nickName = nextNick || null
  const nextAvatar = form.accountAvatar.trim()
  if (nextAvatar !== saved.accountAvatar.trim()) patch.accountAvatar = nextAvatar || null
  const nextMobile = form.mobile.trim()
  if (nextMobile && nextMobile !== saved.mobile.trim()) patch.mobile = nextMobile
  const nextEmail = form.email.trim()
  if (nextEmail && nextEmail !== saved.email.trim()) patch.email = nextEmail
  const nextRemark = form.remark.trim()
  if (nextRemark !== saved.remark.trim()) patch.remark = nextRemark || null
  return patch
}

/** 保存成功后先把本地 me 对齐，避免静默刷新失败时界面还显示旧值 */
function applyPatchToUser(user: AdmProfileUser, patch: ProfilePatch): AdmProfileUser {
  const next: AdmProfileUser = { ...user }
  if (patch.nickName !== undefined) next.nickName = patch.nickName
  if (patch.accountAvatar !== undefined) next.accountAvatar = patch.accountAvatar
  if (patch.mobile !== undefined) next.mobile = patch.mobile
  if (patch.email !== undefined) next.email = patch.email
  if (patch.remark !== undefined) next.remark = patch.remark
  return next
}

function Avatar({
  src,
  name,
  size,
  className,
}: {
  src?: string | null
  name?: string | null
  size: 'md' | 'hero'
  className?: string
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const trimmed = (src ?? '').trim()
  const showImg = Boolean(trimmed) && failedSrc !== trimmed
  const initial = Array.from((name ?? '').trim())[0]?.toUpperCase() || 'U'
  return (
    <span className={cx('prof-avatar', `size-${size}`, className)} aria-hidden="true">
      {showImg ? (
        <img src={trimmed} alt="" loading="lazy" onError={() => setFailedSrc(trimmed)} />
      ) : (
        <span className="prof-avatar-letter">{initial}</span>
      )}
    </span>
  )
}

/** 口令输入：带显隐切换；显隐按钮有 aria-label / aria-pressed，真不知道自己在打什么时不至于盲打 */
function PwdInput({
  id,
  value,
  autoComplete,
  readOnly,
  invalid,
  describedBy,
  inputRef,
  onChange,
}: {
  id: string
  value: string
  autoComplete: string
  readOnly?: boolean
  invalid?: boolean
  describedBy?: string
  inputRef?: RefObject<HTMLInputElement | null>
  onChange: (value: string) => void
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="prof-pwd">
      <input
        id={id}
        ref={inputRef}
        className={cx('input', invalid && 'has-error')}
        type={show ? 'text' : 'password'}
        value={value}
        autoComplete={autoComplete}
        readOnly={readOnly}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className="prof-pwd-toggle"
        aria-label={show ? '隐藏口令' : '显示口令'}
        aria-pressed={show}
        title={show ? '隐藏口令' : '显示口令'}
        onClick={() => setShow((s) => !s)}
      >
        {show ? IconEyeOff : <IconEye size={15} />}
      </button>
    </div>
  )
}

export function ProfileApp() {
  const { session, updateSession, logout } = useAuth()
  const toast = useToast()
  const routes = useShellRoutes()
  const profileRoute = routes.profile
  const [tab, setTab] = useState<TabId>(() => tabFromRoute(profileRoute))
  const scrollRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({})

  useEffect(() => {
    if (profileRoute) setTab(tabFromRoute(profileRoute))
  }, [profileRoute])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
  }, [tab])

  const [me, setMe] = useState<AdmMe | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const seqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      seqRef.current += 1
    }
  }, [])

  const loadMe = useCallback(async (silent = false) => {
    const seq = ++seqRef.current
    if (silent) setRefreshing(true)
    else setLoading(true)
    setError('')
    try {
      const next = await profileApi.me()
      if (!mountedRef.current || seqRef.current !== seq) return
      setMe(next)
    } catch (e) {
      if (!mountedRef.current || seqRef.current !== seq) return
      setError(e instanceof Error && e.message ? e.message : '读取账号信息失败')
    } finally {
      if (mountedRef.current && seqRef.current === seq) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadMe()
  }, [loadMe])

  /** 未加载到 me 时退回本地会话里的身份字段；角色权限保持空，不伪造 */
  const fallbackUser = useMemo<AdmProfileUser>(
    () => ({
      id: session?.userId ?? '',
      name: session?.name ?? '',
      nickName: session?.nickName,
      accountAvatar: session?.accountAvatar,
      remark: '',
    }),
    [session],
  )
  const user = me?.user ?? fallbackUser
  const loginName = user.name || session?.name || '—'
  const userId = user.id || session?.userId || '—'

  // ---- 资料表单 ----
  // savedForm 存「服务端最后一次确认的值」，和正在编辑的 form 分开：
  // 这样 me 晚一步回来时能安全回填基线与表单，而不会把旧会话值误判成未保存修改。
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const fieldId = (name: string) => `prof-${baseId}-${name}`
  const backendForm = useMemo(() => formFromUser(user), [user])
  const [form, setForm] = useState<ProfileForm>(() => formFromUser(fallbackUser))
  const [savedForm, setSavedForm] = useState<ProfileForm>(() => formFromUser(fallbackUser))
  const patchPreview = useMemo(() => buildProfilePatch(form, savedForm), [form, savedForm])
  const changedCount = Object.keys(patchPreview).length
  const dirty = changedCount > 0

  useEffect(() => {
    // 有未保存草稿时不覆盖；没有草稿时把基线和表单一起同步成最新账号数据
    if (Object.keys(buildProfilePatch(form, savedForm)).length > 0) return
    setForm(backendForm)
    setSavedForm(backendForm)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendForm])

  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<{ mobile?: string; email?: string }>({})
  const fileRef = useRef<HTMLInputElement>(null)
  const mobileRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const [uploadError, setUploadError] = useState('')
  const [clearField, setClearField] = useState<'mobile' | 'email' | null>(null)
  const [clearing, setClearing] = useState(false)

  const patchForm = (patch: Partial<ProfileForm>) => {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  const resetForm = () => {
    if (saving) return
    setForm(savedForm)
    setFieldErrors({})
    setUploadError('')
  }

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`${label}已复制`)
    } catch {
      toast.error('复制失败，请手动选择后复制')
    }
  }

  const pickAvatar = async (file: File | undefined) => {
    if (!file || uploading) return
    if (!file.type.startsWith('image/')) {
      toast.error('只能选择图片文件')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('头像不能超过 5 MB')
      return
    }
    setUploading(true)
    setUploadError('')
    try {
      const url = await profileApi.uploadAvatar(file)
      if (!mountedRef.current) return
      patchForm({ accountAvatar: url })
      toast.success('头像已上传，点击「保存修改」后生效')
    } catch (e) {
      if (!mountedRef.current) return
      const message = e instanceof Error && e.message ? e.message : '头像上传失败'
      setUploadError(message)
      toast.error(message)
    } finally {
      if (mountedRef.current) setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const saveProfile = async () => {
    if (saving) return
    if (!userId || userId === '—') {
      toast.error('无法确定当前账号 ID，暂不能保存')
      return
    }
    const errors: { mobile?: string; email?: string } = {}
    const mobileErr = validateProfileField('mobile', form.mobile)
    const emailErr = validateProfileField('email', form.email)
    if (mobileErr) errors.mobile = mobileErr
    if (emailErr) errors.email = emailErr
    setFieldErrors(errors)
    if (errors.mobile) {
      mobileRef.current?.focus()
      return
    }
    if (errors.email) {
      emailRef.current?.focus()
      return
    }

    const patch = buildProfilePatch(form, savedForm)
    if (Object.keys(patch).length === 0) {
      toast.info('资料没有改动')
      return
    }
    const nextNick = form.nickName.trim()
    const nextAvatar = form.accountAvatar.trim()
    const nextMobile = form.mobile.trim()
    const nextEmail = form.email.trim()

    setSaving(true)
    try {
      await profileApi.save(user.id || userId, patch)
      if (!mountedRef.current) return
      const normalized: ProfileForm = {
        nickName: nextNick,
        accountAvatar: nextAvatar,
        mobile: nextMobile,
        email: nextEmail,
        remark: form.remark.trim(),
      }
      setForm(normalized)
      setSavedForm(normalized)
      setMe((prev) => (prev ? { ...prev, user: applyPatchToUser(prev.user, patch) } : prev))
      updateSession({
        nickName: nextNick || undefined,
        accountAvatar: nextAvatar || undefined,
      })
      if (session?.name) {
        rememberLoginAccount(session.name, {
          name: nextNick || user.name || session.name,
          userId,
          avatar: nextAvatar || undefined,
        })
      }
      toast.success('资料已保存')
      await loadMe(true)
    } catch (e) {
      if (mountedRef.current) {
        toast.error(e instanceof Error && e.message ? e.message : '保存资料失败')
      }
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const confirmClear = async () => {
    if (!clearField || clearing) return
    const field = clearField
    const label = field === 'mobile' ? '手机号' : '邮箱'
    const patch: ProfilePatch = field === 'mobile' ? { mobile: null } : { email: null }
    setClearing(true)
    try {
      await profileApi.save(user.id || userId, patch)
      if (!mountedRef.current) return
      setMe((prev) => (prev ? { ...prev, user: applyPatchToUser(prev.user, patch) } : prev))
      setForm((prev) => ({ ...prev, [field]: '' }))
      setSavedForm((prev) => ({ ...prev, [field]: '' }))
      setFieldErrors((prev) => ({ ...prev, [field]: undefined }))
      toast.success(`${label}已解绑`)
      setClearField(null)
      await loadMe(true)
    } catch (e) {
      if (mountedRef.current) {
        toast.error(e instanceof Error && e.message ? e.message : `${label}解绑失败`)
      }
    } finally {
      if (mountedRef.current) setClearing(false)
    }
  }

  // ---- 口令 ----
  // 登录 / 审核 / 支付三套口令共用一套输入框：切类型时清空，避免把上一套的
  // 明文留在另一套表单里被误提交。三者都先验一次登录口令，确认是本人操作。
  const [pwdKind, setPwdKind] = useState<PwdKind>('login')
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [pwdError, setPwdError] = useState('')
  const [pwdInvalid, setPwdInvalid] = useState<'old' | 'new' | 'confirm' | null>(null)
  const [pwdSaving, setPwdSaving] = useState(false)
  const [pwdConfirmOpen, setPwdConfirmOpen] = useState(false)
  const [auxConfirm, setAuxConfirm] = useState<{
    kind: 'audit' | 'pay'
    action: 'save' | 'clear'
  } | null>(null)
  const [pwdChanged, setPwdChanged] = useState(false)
  const [signOutBusy, setSignOutBusy] = useState(false)
  const oldPwdRef = useRef<HTMLInputElement>(null)
  const newPwdRef = useRef<HTMLInputElement>(null)
  const confirmPwdRef = useRef<HTMLInputElement>(null)

  const clearPwdError = () => {
    if (!pwdError && !pwdInvalid) return
    setPwdError('')
    setPwdInvalid(null)
  }

  const switchPwdKind = (next: PwdKind) => {
    if (pwdSaving || next === pwdKind) return
    setPwdKind(next)
    setOldPwd('')
    setNewPwd('')
    setConfirmPwd('')
    setPwdError('')
    setPwdInvalid(null)
  }

  const auxLabel = (kind: 'audit' | 'pay') => (kind === 'audit' ? '审核口令' : '支付口令')

  /** 三套口令的输入校验一致：当前口令必填、新口令至少 6 位、两次一致 */
  const validatePwdInputs = (): boolean => {
    setPwdError('')
    setPwdInvalid(null)
    if (!oldPwd) {
      setPwdInvalid('old')
      setPwdError(pwdKind === 'login' ? '请输入当前口令' : '请输入当前登录口令')
      oldPwdRef.current?.focus()
      return false
    }
    if (newPwd.length < 6) {
      setPwdInvalid('new')
      setPwdError('新口令至少 6 位')
      newPwdRef.current?.focus()
      return false
    }
    if (newPwd !== confirmPwd) {
      setPwdInvalid('confirm')
      setPwdError('两次输入的新口令不一致')
      confirmPwdRef.current?.focus()
      return false
    }
    if (pwdKind === 'login' && newPwd === oldPwd) {
      setPwdInvalid('new')
      setPwdError('新口令不能与当前口令相同')
      newPwdRef.current?.focus()
      return false
    }
    return true
  }

  const requestChangePassword = () => {
    if (pwdSaving) return
    if (!validatePwdInputs()) return
    if (pwdKind === 'login') {
      setPwdConfirmOpen(true)
      return
    }
    setAuxConfirm({ kind: pwdKind, action: 'save' })
  }

  /** 清空审核 / 支付口令也必须先给登录口令：没有身份确认不能让口令被清掉 */
  const requestClearAux = () => {
    if (pwdSaving || pwdKind === 'login') return
    setPwdError('')
    setPwdInvalid(null)
    if (!oldPwd) {
      setPwdInvalid('old')
      setPwdError('请先输入当前登录口令，用于确认是本人操作')
      oldPwdRef.current?.focus()
      return
    }
    setAuxConfirm({ kind: pwdKind, action: 'clear' })
  }

  const submitChangePassword = async () => {
    if (pwdSaving) return
    setPwdSaving(true)
    try {
      await profileApi.changePassword(sm3(oldPwd), sm3(newPwd))
      if (!mountedRef.current) return
      setPwdConfirmOpen(false)
      updateSession({ loginPswdDefault: false })
      setOldPwd('')
      setNewPwd('')
      setConfirmPwd('')
      setPwdChanged(true)
      toast.success('登录口令已修改')
    } catch (e) {
      if (!mountedRef.current) return
      setPwdConfirmOpen(false)
      const message = e instanceof Error && e.message ? e.message : '修改口令失败'
      setPwdError(message)
      toast.error(message)
    } finally {
      if (mountedRef.current) setPwdSaving(false)
    }
  }

  /** 保存或清空审核 / 支付口令：成功后只刷新「是否已设置」，不影响当前会话 */
  const submitAuxPassword = async () => {
    if (!auxConfirm || pwdSaving) return
    const { kind, action } = auxConfirm
    setPwdSaving(true)
    try {
      await profileApi.changeAuxPassword(kind, sm3(oldPwd), action === 'clear' ? null : sm3(newPwd))
      if (!mountedRef.current) return
      setAuxConfirm(null)
      setMe((prev) =>
        prev
          ? kind === 'audit'
            ? { ...prev, auditPswdSet: action !== 'clear' }
            : { ...prev, payPswdSet: action !== 'clear' }
          : prev,
      )
      setOldPwd('')
      setNewPwd('')
      setConfirmPwd('')
      setPwdError('')
      setPwdInvalid(null)
      toast.success(action === 'clear' ? `${auxLabel(kind)}已清空` : `${auxLabel(kind)}已保存`)
      await loadMe(true)
    } catch (e) {
      if (!mountedRef.current) return
      setAuxConfirm(null)
      const message = e instanceof Error && e.message ? e.message : `${auxLabel(kind)}保存失败`
      setPwdError(message)
      toast.error(message)
    } finally {
      if (mountedRef.current) setPwdSaving(false)
    }
  }

  const signOut = async () => {
    if (signOutBusy) return
    setSignOutBusy(true)
    try {
      await logout()
    } finally {
      if (mountedRef.current) setSignOutBusy(false)
    }
  }

  // ---- 权限 ----
  const [permQuery, setPermQuery] = useState('')
  /** null = 还没手动动过：默认只展开第一组 */
  const [openSubjects, setOpenSubjects] = useState<Set<string> | null>(null)

  const permGroups = useMemo(() => {
    const bySubject = new Map<string, AdmProfilePerm[]>()
    for (const perm of me?.perms ?? []) {
      const subject = perm.subject?.trim() || '未分类'
      const list = bySubject.get(subject) ?? []
      list.push(perm)
      bySubject.set(subject, list)
    }
    return [...bySubject.entries()]
      .map<[string, AdmProfilePerm[]]>(([subject, perms]) => [
        subject,
        perms
          .slice()
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)),
      ])
      .sort(
        (a, b) =>
          b[1].reduce((sum, p) => sum + (p.urns?.length ?? 0), 0) -
            a[1].reduce((sum, p) => sum + (p.urns?.length ?? 0), 0) || a[0].localeCompare(b[0]),
      )
  }, [me?.perms])

  const permFilter = permQuery.trim().toLowerCase()
  const visibleGroups = useMemo(() => {
    if (!permFilter) return permGroups
    const result: [string, AdmProfilePerm[]][] = []
    for (const [subject, perms] of permGroups) {
      if (subject.toLowerCase().includes(permFilter)) {
        result.push([subject, perms])
        continue
      }
      const matched = perms.filter(
        (p) =>
          (p.name ?? '').toLowerCase().includes(permFilter) ||
          (p.urns ?? []).some((urn) => urn.toLowerCase().includes(permFilter)),
      )
      if (matched.length) result.push([subject, matched])
    }
    return result
  }, [permGroups, permFilter])

  const firstSubject = permGroups[0]?.[0] ?? ''
  const effectiveOpen = useMemo(
    () => openSubjects ?? new Set<string>(firstSubject ? [firstSubject] : []),
    [openSubjects, firstSubject],
  )
  const allOpen =
    visibleGroups.length > 0 &&
    visibleGroups.every(([subject]) => (permFilter ? true : effectiveOpen.has(subject)))
  const matchedPermCount = visibleGroups.reduce((sum, [, perms]) => sum + perms.length, 0)

  const toggleSubject = (subject: string, open: boolean) => {
    setOpenSubjects((prev) => {
      const next = new Set(prev ?? effectiveOpen)
      if (open) next.add(subject)
      else next.delete(subject)
      return next
    })
  }


  // ---- 展示派生值 ----
  const loginPswdDefault = Boolean(session?.loginPswdDefault)
  const accountStatus = user.locked
    ? { text: '已锁定', tone: 'danger' as const }
    : user.enabled === false
      ? { text: '已停用', tone: 'warn' as const }
      : me
        ? { text: '正常', tone: 'ok' as const }
        : session
          ? { text: '已登录', tone: 'ok' as const }
          : { text: '未登录', tone: 'warn' as const }
  const roleCount = me?.roles.length ?? 0
  const permCount = me?.perms?.length ?? 0
  const permUrnCount = me?.permUrns?.length ?? 0
  const previewName = form.nickName.trim() || user.name || session?.name || '未登录'
  const previewAvatar = form.accountAvatar
  const hasAvatar = Boolean(previewAvatar.trim())

  const activeTab = TABS.find((t) => t.id === tab) ?? TABS[0]
  const goTab = (next: TabId) => setTab(next)

  // ---- 口令类型的文案 ----
  // 三套口令共用一张表单，标签与提示按类型切换；状态值只用于展示，不参与校验。
  const pwdKinds: Array<{ id: PwdKind; label: string; state: string }> = [
    { id: 'login', label: '登录口令', state: loginPswdDefault ? '仍为初始口令' : '已修改' },
    { id: 'audit', label: '审核口令', state: me?.auditPswdSet ? '已设置' : '未设置' },
    { id: 'pay', label: '支付口令', state: me?.payPswdSet ? '已设置' : '未设置' },
  ]
  const pwdKindSet =
    pwdKind === 'login'
      ? !loginPswdDefault
      : pwdKind === 'audit'
        ? Boolean(me?.auditPswdSet)
        : Boolean(me?.payPswdSet)
  const pwdKindAside =
    pwdKind === 'login'
      ? '新口令至少 6 位，不能与当前口令相同'
      : pwdKind === 'audit'
        ? '未设置时，高危操作改用登录口令校验'
        : '与登录口令、审核口令相互独立'
  const pwdFootNote =
    pwdKind === 'login'
      ? '修改后所有设备需要重新登录'
      : pwdKind === 'audit'
        ? '审核口令只用于高危确认，改动不影响登录'
        : '支付口令只用于支付确认，改动不影响登录'
  const pwdOldLabel = pwdKind === 'login' ? '当前口令' : '当前登录口令'
  const pwdNewLabel =
    pwdKind === 'login' ? '新口令' : pwdKind === 'audit' ? '新审核口令' : '新支付口令'
  const pwdConfirmLabel = pwdKind === 'login' ? '确认新口令' : `确认${pwdNewLabel.slice(1)}`

  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const idx = TABS.findIndex((t) => t.id === tab)
    let next = -1
    if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length
    else if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = TABS.length - 1
    if (next < 0) return
    e.preventDefault()
    const id = TABS[next].id
    goTab(id)
    tabRefs.current[id]?.focus()
  }

  const mobileClearedWithoutUnbind = Boolean(savedForm.mobile.trim()) && !form.mobile.trim()
  const emailClearedWithoutUnbind = Boolean(savedForm.email.trim()) && !form.email.trim()
  const mobileMsg = fieldErrors.mobile ?? (mobileClearedWithoutUnbind ? '留空不会解绑；如需解绑请点「解绑」。' : '')
  const emailMsg = fieldErrors.email ?? (emailClearedWithoutUnbind ? '留空不会解绑；如需解绑请点「解绑」。' : '')

  return (
    <div className="prof-app">
      <header className="prof-top">
        <div className="prof-top-text">
          <h1 className="prof-title">{activeTab.label}</h1>
          <p className="prof-sub">{activeTab.desc}</p>
        </div>
        <button
          type="button"
          className={cx('prof-refresh', refreshing && 'spinning')}
          aria-label="重新读取账号信息"
          aria-busy={refreshing}
          title="重新读取账号信息"
          onClick={() => {
            if (!refreshing) void loadMe(true)
          }}
        >
          <IconRefresh size={16} />
        </button>
      </header>

      <div className="prof-tabs" role="tablist" aria-label="个人中心">
        {TABS.map((item) => (
          <button
            key={item.id}
            id={`prof-tab-${item.id}`}
            ref={(el) => {
              tabRefs.current[item.id] = el
            }}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls="prof-panel"
            tabIndex={tab === item.id ? 0 : -1}
            className={cx('prof-tab-btn', tab === item.id && 'on')}
            onClick={() => goTab(item.id)}
            onKeyDown={onTabKeyDown}
          >
            <span className="prof-tab-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span>{item.label}</span>
            {item.id === 'security' && loginPswdDefault ? (
              <span className="prof-tab-dot" title="初始口令未修改">
                <span className="sr-only">初始口令未修改</span>
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <div className="prof-scroll" ref={scrollRef}>
        <div
          className="prof-panel"
          id="prof-panel"
          role="tabpanel"
          aria-labelledby={`prof-tab-${tab}`}
        >
          {error && (
            <div className="prof-banner danger" role="alert">
              <span className="prof-banner-icon">
                <IconAlert size={16} />
              </span>
              <div className="prof-banner-text">
                <strong>账号信息读取失败</strong>
                <span>{error}</span>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                aria-busy={refreshing}
                onClick={() => void loadMe(true)}
              >
                重试
              </button>
            </div>
          )}

          {tab === 'account' && (
            <div className="prof-tab">
              <section className="prof-hero" aria-label="个人名片">
                <button
                  type="button"
                  className="prof-avatar-btn"
                  aria-label="更换头像"
                  aria-busy={uploading}
                  onClick={() => {
                    if (!uploading) fileRef.current?.click()
                  }}
                >
                  <Avatar src={previewAvatar} name={previewName} size="hero" />
                  <span className="prof-avatar-overlay" aria-hidden="true">
                    {uploading ? <span className="prof-spinner" /> : IconCamera}
                  </span>
                </button>

                <div className="prof-hero-main">
                  <div className="prof-hero-top">
                    <h2 className="prof-hero-name">{previewName}</h2>
                    <span className={cx('prof-pill', `tone-${accountStatus.tone}`)}>
                      <i aria-hidden="true" />
                      {accountStatus.text}
                    </span>
                    <span className="prof-hero-handle">@{loginName}</span>
                    <span className="prof-hero-id">
                      用户 ID <span className="mono">{userId}</span>
                      {userId !== '—' && (
                        <button
                          type="button"
                          className="prof-copy"
                          aria-label="复制用户 ID"
                          title="复制用户 ID"
                          onClick={() => void copyText(userId, '用户 ID')}
                        >
                          <IconCopy size={12} />
                        </button>
                      )}
                    </span>
                  </div>
                  <div className="prof-hero-meta">
                    <button
                      type="button"
                      className={cx('prof-meta-btn', loginPswdDefault && 'warn')}
                      onClick={() => goTab('security')}
                    >
                      登录口令 {loginPswdDefault ? '仍为初始口令 · 去修改' : '已修改'}
                    </button>
                    <span className="prof-meta-item">
                      会话有效期至 <span className="mono">{sessionExpiry(session?.expireMs)}</span>
                    </span>
                  </div>
                </div>

                <div className="prof-hero-actions">
                  <button
                    type="button"
                    className="btn"
                    title="支持 JPG / PNG / GIF / WebP，5 MB 以内"
                    aria-busy={uploading}
                    onClick={() => {
                      if (!uploading) fileRef.current?.click()
                    }}
                  >
                    {uploading ? <span className="prof-spinner" /> : <IconUpload size={14} />}
                    {uploading ? '上传中…' : hasAvatar ? '更换头像' : '上传头像'}
                  </button>
                  {hasAvatar && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      aria-busy={uploading}
                      onClick={() => {
                        if (!uploading) patchForm({ accountAvatar: '' })
                      }}
                    >
                      移除头像
                    </button>
                  )}
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="prof-file"
                  onChange={(e) => void pickAvatar(e.target.files?.[0])}
                />
              </section>

              {uploadError && (
                <p className="prof-inline-error" role="alert">
                  {uploadError}
                </p>
              )}

              <form
                className="prof-card prof-form-card prof-card-fill"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void saveProfile()
                }}
              >
                <div className="prof-card-head">
                  <h3>基本资料</h3>
                  <span className="prof-card-aside">登录名由管理员分配，不能修改</span>
                </div>

                <div className="prof-form-grid">
                  <div className="prof-field">
                    <label className="label" htmlFor={fieldId('nick')}>
                      昵称
                    </label>
                    <input
                      id={fieldId('nick')}
                      className="input"
                      value={form.nickName}
                      maxLength={50}
                      placeholder="留空时显示登录名"
                      autoComplete="nickname"
                      readOnly={saving}
                      onChange={(e) => patchForm({ nickName: e.target.value })}
                    />
                  </div>

                  <div className="prof-field">
                    <div className="prof-label-row">
                      <label className="label" htmlFor={fieldId('mobile')}>
                        手机号
                      </label>
                      {user.mobile ? (
                        user.mobileVerified ? (
                          <span className="prof-tag ok">已验证</span>
                        ) : (
                          <span className="prof-tag">未验证</span>
                        )
                      ) : null}
                    </div>
                    <div className="prof-input-row">
                      <input
                        id={fieldId('mobile')}
                        ref={mobileRef}
                        className={cx('input', fieldErrors.mobile && 'has-error')}
                        value={form.mobile}
                        inputMode="tel"
                        autoComplete="tel"
                        maxLength={11}
                        placeholder={savedForm.mobile ? '输入新的手机号' : '未绑定手机号'}
                        readOnly={saving}
                        aria-invalid={Boolean(fieldErrors.mobile) || undefined}
                        aria-describedby={mobileMsg ? fieldId('mobile-msg') : undefined}
                        onBlur={(e) =>
                          setFieldErrors((prev) => ({
                            ...prev,
                            mobile: validateProfileField('mobile', e.target.value) || undefined,
                          }))
                        }
                        onChange={(e) => {
                          if (fieldErrors.mobile) {
                            setFieldErrors((prev) => ({ ...prev, mobile: undefined }))
                          }
                          patchForm({ mobile: e.target.value })
                        }}
                      />
                      {savedForm.mobile && (
                        <button
                          type="button"
                          className="prof-unbind"
                          onClick={() => setClearField('mobile')}
                        >
                          解绑
                        </button>
                      )}
                    </div>
                    {mobileMsg && (
                      <p
                        id={fieldId('mobile-msg')}
                        className={cx('prof-field-msg', fieldErrors.mobile && 'error')}
                      >
                        {mobileMsg}
                      </p>
                    )}
                  </div>

                  <div className="prof-field">
                    <div className="prof-label-row">
                      <label className="label" htmlFor={fieldId('email')}>
                        邮箱
                      </label>
                      {user.email ? (
                        user.emailVerified ? (
                          <span className="prof-tag ok">已验证</span>
                        ) : (
                          <span className="prof-tag">未验证</span>
                        )
                      ) : null}
                    </div>
                    <div className="prof-input-row">
                      <input
                        id={fieldId('email')}
                        ref={emailRef}
                        className={cx('input', fieldErrors.email && 'has-error')}
                        value={form.email}
                        inputMode="email"
                        autoComplete="email"
                        maxLength={50}
                        placeholder={savedForm.email ? '输入新的邮箱' : '未绑定邮箱'}
                        readOnly={saving}
                        aria-invalid={Boolean(fieldErrors.email) || undefined}
                        aria-describedby={emailMsg ? fieldId('email-msg') : undefined}
                        onBlur={(e) =>
                          setFieldErrors((prev) => ({
                            ...prev,
                            email: validateProfileField('email', e.target.value) || undefined,
                          }))
                        }
                        onChange={(e) => {
                          if (fieldErrors.email) {
                            setFieldErrors((prev) => ({ ...prev, email: undefined }))
                          }
                          patchForm({ email: e.target.value })
                        }}
                      />
                      {savedForm.email && (
                        <button
                          type="button"
                          className="prof-unbind"
                          onClick={() => setClearField('email')}
                        >
                          解绑
                        </button>
                      )}
                    </div>
                    {emailMsg && (
                      <p
                        id={fieldId('email-msg')}
                        className={cx('prof-field-msg', fieldErrors.email && 'error')}
                      >
                        {emailMsg}
                      </p>
                    )}
                  </div>

                  <div className="prof-field">
                    <label className="label" htmlFor={fieldId('remark')}>
                      备注 <span className="prof-label-opt">可选</span>
                    </label>
                    <input
                      id={fieldId('remark')}
                      className="input"
                      value={form.remark}
                      maxLength={50}
                      placeholder="给自己或管理员看的补充说明"
                      readOnly={saving}
                      onChange={(e) => patchForm({ remark: e.target.value })}
                    />
                  </div>
                </div>

                <div className="prof-form-foot">
                  <span
                    className={cx('prof-save-state', dirty && 'is-dirty')}
                    role="status"
                    aria-live="polite"
                  >
                    {saving
                      ? '正在保存…'
                      : dirty
                        ? `有 ${changedCount} 项修改未保存`
                        : '所有更改已保存'}
                  </span>
                  <div className="prof-form-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={!dirty || saving}
                      onClick={resetForm}
                    >
                      还原
                    </button>
                    <button
                      type="submit"
                      className={cx('btn', dirty && 'btn-primary')}
                      aria-busy={saving}
                    >
                      {saving ? '保存中…' : '保存修改'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          )}

          {tab === 'security' && (
            <div className="prof-tab">
              {loginPswdDefault && (
                <div className="prof-notice warn" role="status">
                  <span className="prof-notice-icon">
                    <IconAlert size={16} />
                  </span>
                  <div className="prof-notice-text">
                    <strong>账号还在使用初始口令</strong>
                    <span>建议现在改成只有你知道的口令。</span>
                  </div>
                </div>
              )}

              <section className="prof-card" aria-labelledby="prof-session-title">
                <div className="prof-card-head">
                  <h3 id="prof-session-title">本次登录</h3>
                </div>
                <dl className="prof-kv prof-kv-grid">
                  <div>
                    <dt>登录口令</dt>
                    <dd className={loginPswdDefault ? 'tone-warn' : 'tone-ok'}>
                      {loginPswdDefault ? '仍为初始口令' : '已修改'}
                    </dd>
                  </div>
                  <div>
                    <dt>审核口令</dt>
                    <dd className={me?.auditPswdSet ? 'tone-ok' : undefined}>
                      {me?.auditPswdSet ? '已设置' : '未设置 · 按登录口令校验'}
                    </dd>
                  </div>
                  <div>
                    <dt>支付口令</dt>
                    <dd className={me?.payPswdSet ? 'tone-ok' : undefined}>
                      {me?.payPswdSet ? '已设置' : '未设置'}
                    </dd>
                  </div>
                  <div>
                    <dt>会话有效期至</dt>
                    <dd className="mono">{sessionExpiry(session?.expireMs)}</dd>
                  </div>
                  <div>
                    <dt>最近登录</dt>
                    <dd className="mono">{me ? formatMs(me.user.lastLoginMs) : '—'}</dd>
                  </div>
                  <div>
                    <dt>登录记录 ID</dt>
                    <dd className="mono">{session?.loginLogId || '—'}</dd>
                  </div>
                </dl>
              </section>

              {pwdChanged ? (
                <section className="prof-card prof-success" aria-live="polite">
                  <span className="prof-success-icon">
                    <IconCheck size={22} />
                  </span>
                  <h3>登录口令已修改</h3>
                  <p>
                    所有设备上的旧登录会话已经失效（包括当前窗口）。请使用新口令重新登录。
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-busy={signOutBusy}
                    onClick={() => void signOut()}
                  >
                    {signOutBusy ? '正在退出…' : '重新登录'}
                  </button>
                </section>
              ) : (
                <form
                  className="prof-card prof-form-card prof-card-fill"
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault()
                    requestChangePassword()
                  }}
                >
                  <div className="prof-card-head">
                    <h3 id="prof-pwd-title">修改口令</h3>
                    <span className="prof-card-aside">{pwdKindAside}</span>
                  </div>

                  {/* 三套口令一套表单：切换类型只换标签与提交目标，不新增三份几乎一样的表单 */}
                  <div className="prof-pwd-kinds" role="group" aria-label="口令类型">
                    {pwdKinds.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={pwdKind === item.id}
                        disabled={pwdSaving}
                        className={cx('prof-pwd-kind', pwdKind === item.id && 'on')}
                        onClick={() => switchPwdKind(item.id)}
                      >
                        <span className="prof-pwd-kind-label">{item.label}</span>
                        <span className="prof-pwd-kind-state">{item.state}</span>
                      </button>
                    ))}
                  </div>

                  <div className="prof-form-grid prof-form-grid-3">
                    <div className="prof-field">
                      <label className="label" htmlFor={fieldId('old-pwd')}>
                        {pwdOldLabel}
                      </label>
                      <PwdInput
                        id={fieldId('old-pwd')}
                        value={oldPwd}
                        autoComplete="current-password"
                        readOnly={pwdSaving}
                        invalid={pwdInvalid === 'old'}
                        inputRef={oldPwdRef}
                        onChange={(v) => {
                          clearPwdError()
                          setOldPwd(v)
                        }}
                      />
                    </div>
                    <div className="prof-field">
                      <label className="label" htmlFor={fieldId('new-pwd')}>
                        {pwdNewLabel}
                      </label>
                      <PwdInput
                        id={fieldId('new-pwd')}
                        value={newPwd}
                        autoComplete="new-password"
                        readOnly={pwdSaving}
                        invalid={pwdInvalid === 'new'}
                        inputRef={newPwdRef}
                        onChange={(v) => {
                          clearPwdError()
                          setNewPwd(v)
                        }}
                      />
                    </div>
                    <div className="prof-field">
                      <label className="label" htmlFor={fieldId('confirm-pwd')}>
                        {pwdConfirmLabel}
                      </label>
                      <PwdInput
                        id={fieldId('confirm-pwd')}
                        value={confirmPwd}
                        autoComplete="new-password"
                        readOnly={pwdSaving}
                        invalid={pwdInvalid === 'confirm'}
                        inputRef={confirmPwdRef}
                        onChange={(v) => {
                          clearPwdError()
                          setConfirmPwd(v)
                        }}
                      />
                    </div>
                  </div>

                  {pwdError && (
                    <p className="prof-inline-error prof-error-box" role="alert">
                      {pwdError}
                    </p>
                  )}

                  <div className="prof-form-foot">
                    <span className="prof-save-state">{pwdFootNote}</span>
                    <div className="prof-form-actions">
                      {pwdKind !== 'login' && pwdKindSet && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={pwdSaving}
                          onClick={requestClearAux}
                        >
                          清空{pwdKind === 'audit' ? '审核' : '支付'}口令
                        </button>
                      )}
                      <button
                        type="submit"
                        className="btn btn-primary"
                        aria-busy={pwdSaving}
                      >
                        {pwdSaving ? '提交中…' : pwdKind === 'login' ? '修改口令' : '保存口令'}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          )}

          {tab === 'access' && (
            <div className="prof-tab">
              <section className="prof-card" aria-labelledby="prof-access-title">
                <div className="prof-card-head prof-card-head-stack">
                  <div>
                    <h3 id="prof-access-title">角色与权限</h3>
                    <p className="prof-card-sub">
                      {me
                        ? permFilter
                          ? `找到 ${matchedPermCount} 项匹配的权限`
                          : `${roleCount} 个角色 · ${permCount} 项权限 · ${permUrnCount} 个权限标识`
                        : loading
                          ? '正在读取…'
                          : '从账号权限中读取'}
                    </p>
                  </div>
                  {me && permCount > 0 && (
                    <div className="prof-perm-tools">
                      <div className="prof-search">
                        <span className="prof-search-icon" aria-hidden="true">
                          {ICON_SEARCH}
                        </span>
                        <input
                          className="input prof-search-input"
                          type="search"
                          value={permQuery}
                          placeholder="搜索权限名称或标识"
                          aria-label="搜索权限名称或标识"
                          onChange={(e) => setPermQuery(e.target.value)}
                        />
                        {permQuery && (
                          <button
                            type="button"
                            className="prof-search-clear"
                            aria-label="清空搜索"
                            onClick={() => setPermQuery('')}
                          >
                            <IconClose size={13} />
                          </button>
                        )}
                      </div>
                      {!permFilter && visibleGroups.length > 0 && (
                        /* 规范 §7 第 8 条：展开 / 收起只留图标 + hint，不写字。 */
                        <TreeExpandControls
                          label="权限分组"
                          dense
                          allExpanded={allOpen}
                          allCollapsed={!allOpen && visibleGroups.every(([subject]) => !effectiveOpen.has(subject))}
                          onExpandAll={() => setOpenSubjects(new Set(permGroups.map(([subject]) => subject)))}
                          onCollapseAll={() => setOpenSubjects(new Set())}
                        />
                      )}
                    </div>
                  )}
                </div>

                {!me ? (
                  <p className="prof-empty">
                    {error ? '权限信息读取失败，请点击右上角刷新重试。' : '正在读取…'}
                  </p>
                ) : (
                  <>
                    <div className="prof-roles-row">
                      <span className="prof-kicker">角色</span>
                      {me.roles.length === 0 ? (
                        <p className="prof-empty">当前账号还没有分配角色，如需开通请联系管理员。</p>
                      ) : (
                        <div className="prof-role-chips">
                          {me.roles.map((role) => (
                            <span
                              key={role.id}
                              className="prof-chip"
                              title={role.remark || role.name}
                            >
                              {role.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="prof-perm-block">
                      <div className="prof-kicker">权限明细</div>
                      {visibleGroups.length === 0 ? (
                        <p className="prof-empty">
                          {permFilter
                            ? `没有找到包含「${permQuery.trim()}」的权限。`
                            : '当前账号还没有分配任何权限。'}
                        </p>
                      ) : (
                        <div className="prof-perm-list">
                          {visibleGroups.map(([subject, perms]) => {
                            const open = permFilter ? true : effectiveOpen.has(subject)
                            const urnCount = perms.reduce((sum, p) => sum + (p.urns?.length ?? 0), 0)
                            const bodyId = `${fieldId('perm')}-${subject.replace(/[^a-zA-Z0-9_-]/g, '_')}`
                            return (
                              <div key={subject} className={cx('prof-perm-group', open && 'open')}>
                                <button
                                  type="button"
                                  className="prof-perm-head"
                                  aria-expanded={open}
                                  aria-controls={bodyId}
                                  onClick={() => toggleSubject(subject, !open)}
                                >
                                  <span className="prof-perm-caret" aria-hidden="true">
                                    <IconChevronRight size={14} />
                                  </span>
                                  <span className="prof-perm-subject">{subject}</span>
                                  <span className="prof-perm-count">
                                    {perms.length} 项权限 · {urnCount} 个标识
                                  </span>
                                </button>
                                {open && (
                                  <ul className="prof-perm-body" id={bodyId}>
                                    {perms.map((perm) => (
                                      <li key={perm.id ?? perm.name} className="prof-perm-row">
                                        <div className="prof-perm-line">
                                          <span className="prof-perm-name">
                                            {perm.name || '未命名权限'}
                                          </span>
                                          {perm.remark ? (
                                            <span className="prof-perm-remark">{perm.remark}</span>
                                          ) : null}
                                        </div>
                                        {(perm.urns ?? []).length > 0 && (
                                          <div className="prof-perm-urns">
                                            {perm.urns.map((urn) => (
                                              <code key={urn} className="prof-urn">
                                                {urn}
                                              </code>
                                            ))}
                                          </div>
                                        )}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </section>
            </div>
          )}

          {tab === 'credentials' && (
            <div className="prof-tab">
              <section className="prof-card prof-credentials" aria-label="应用凭证">
                <PersonalCredentialsSection />
              </section>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={clearField !== null}
        title={`解绑${clearField === 'mobile' ? '手机号' : '邮箱'}？`}
        description={`解绑后将无法再用该${clearField === 'mobile' ? '手机号' : '邮箱'}登录，此操作会立即生效。`}
        confirmText="解绑"
        danger
        busy={clearing}
        onCancel={() => {
          if (!clearing) setClearField(null)
        }}
        onConfirm={() => void confirmClear()}
      />

      <ConfirmDialog
        open={pwdConfirmOpen}
        title="确认修改登录口令？"
        description="修改后，包括当前窗口在内的所有登录会话都会立即失效，需要用新口令重新登录。"
        confirmText="确认修改"
        busy={pwdSaving}
        onCancel={() => {
          if (!pwdSaving) setPwdConfirmOpen(false)
        }}
        onConfirm={() => void submitChangePassword()}
      />

      <ConfirmDialog
        open={auxConfirm !== null}
        title={
          auxConfirm === null
            ? ''
            : auxConfirm.action === 'clear'
              ? `清空${auxLabel(auxConfirm.kind)}？`
              : `保存${auxLabel(auxConfirm.kind)}？`
        }
        description={
          auxConfirm === null
            ? ''
            : auxConfirm.action === 'clear'
              ? auxConfirm.kind === 'audit'
                ? '清空后，删除等需要审核的高危操作改用登录口令校验。'
                : '清空后视为未设置支付口令，涉及支付的确认会因无口令而无法通过。'
              : `保存后立即生效，只会改动${auxLabel(auxConfirm.kind)}，不影响登录口令。`
        }
        confirmText={auxConfirm?.action === 'clear' ? '清空' : '确认保存'}
        danger={auxConfirm?.action === 'clear'}
        busy={pwdSaving}
        onCancel={() => {
          if (!pwdSaving) setAuxConfirm(null)
        }}
        onConfirm={() => void submitAuxPassword()}
      />
    </div>
  )
}
