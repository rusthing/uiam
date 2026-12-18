/**
 * 个人中心的数据出口：只读聚合 `/adm/auth/me`，写自己的资料与登录口令。
 *
 * 为什么不走 `lib/api.ts` 的 `request`：那一层拼的是 uiam-svr 前缀（`VITE_API_BASE`），
 * 而资料、角色权限、改口令都在 adm 服务上，共用 adm 的统一登录 Cookie（与目录、
 * 我的应用凭证一致）。这里统一拼 `ADM_API_BASE`，401/ADM00005 按统一会话失效复核。
 *
 * 写接口保持 adm-web 个人页的契约：
 * - `PUT /adm/user`：`{ id, ... }`，字段缺省 = 不修改，`null` = 清空；
 * - `POST /adm/auth/change-password`：`oldPswd` / `newPswd` 都是 `SM3(明文)` 的 64 位摘要。
 */
import { ADM_API_BASE, ApiError, getOperatorId, OSS_API_BASE } from './api'
import { authHeaders, readSession } from './auth-core'
import { verifyAndLock } from './session-lock'

/** 当前用户资料（`AdmUserVo` 里个人中心用到的字段；u64 均按字符串返回） */
export interface AdmProfileUser {
  id: string
  name: string
  nickName?: string | null
  accountAvatar?: string | null
  wxAvatar?: string | null
  qqAvatar?: string | null
  ddAvatar?: string | null
  mobile?: string | null
  mobileVerified?: boolean
  email?: string | null
  emailVerified?: boolean
  remark?: string | null
  enabled?: boolean
  locked?: boolean
  lastLoginMs?: string | null
  expireMs?: string | null
  realNameVerified?: boolean
}

export interface AdmProfileRole {
  id: string
  name: string
  remark?: string | null
  sortOrder?: number
}

export interface AdmProfilePerm {
  id: string
  subject: string
  name: string
  urns: string[]
  remark?: string | null
  sortOrder?: number
}

export interface AdmMe {
  user: AdmProfileUser
  /** 是否已设置审核口令：为空时高危校验回退登录口令 */
  auditPswdSet: boolean
  /** 是否已设置支付口令：没有回退规则 */
  payPswdSet: boolean
  roles: AdmProfileRole[]
  perms: AdmProfilePerm[]
  permUrns: string[]
}

interface RoBody<T> {
  result?: number | string
  msg?: string
  code?: string
  detail?: string
  extra?: T
}

function isUnauthorized(status: number, payload?: RoBody<unknown>): boolean {
  return status === 401 || payload?.code === 'ADM00005'
}

function isOk(payload: RoBody<unknown> | undefined): boolean {
  return payload?.result === 1 || payload?.result === '1'
}

async function admRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${ADM_API_BASE}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...authHeaders(),
        'X-User-Id': getOperatorId(),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (error) {
    throw new ApiError(`连不上 adm 服务：${(error as Error).message}`, 0)
  }
  const text = await res.text()
  let payload: RoBody<T> | undefined
  if (text) {
    try {
      payload = JSON.parse(text) as RoBody<T>
    } catch {
      throw new ApiError(text.slice(0, 200) || `HTTP ${res.status}`, res.status)
    }
  }
  if (isUnauthorized(res.status, payload)) {
    await verifyAndLock(`HTTP ${res.status} ${method} ${path}`)
    // 会话还在说明是单条接口的策略拒绝，不把用户踢回登录页；照常把服务端说法带出去
    if (!readSession()) throw new ApiError('', res.status)
    throw new ApiError(payload?.msg || `没有访问权限（HTTP ${res.status}）`, res.status, payload?.detail)
  }
  if (!res.ok || !isOk(payload)) {
    throw new ApiError(payload?.msg || `请求失败（HTTP ${res.status}）`, res.status, payload?.detail)
  }
  return payload?.extra as T
}

function normalizeMe(raw: AdmMe): AdmMe {
  return {
    user: raw?.user ?? ({ id: '', name: '' } as AdmProfileUser),
    auditPswdSet: Boolean(raw?.auditPswdSet),
    payPswdSet: Boolean(raw?.payPswdSet),
    roles: Array.isArray(raw?.roles) ? raw.roles : [],
    perms: Array.isArray(raw?.perms) ? raw.perms : [],
    permUrns: Array.isArray(raw?.permUrns) ? raw.permUrns : [],
  }
}

export const profileApi = {
  /** 当前用户的资料、角色与权限（唯一读入口） */
  me: async (): Promise<AdmMe> => normalizeMe(await admRequest<AdmMe>('GET', '/adm/auth/me')),

  /**
   * 保存本人资料。只提交改动过的字段：缺省 = 不修改，`null` = 清空（对应
   * `Option<Option<T>>` 的 `Some(None)`），空串不会被当成清空。
   */
  save: (
    userId: string,
    patch: {
      nickName?: string | null
      accountAvatar?: string | null
      mobile?: string | null
      email?: string | null
      remark?: string | null
    },
  ): Promise<void> =>
    admRequest<unknown>('PUT', '/adm/user', { id: userId, ...patch }).then(() => undefined),

  /** 修改登录口令；成功后服务端会吊销全部会话（含当前这次），需要重新登录 */
  changePassword: (oldPswd: string, newPswd: string): Promise<void> =>
    admRequest<unknown>('POST', '/adm/auth/change-password', { oldPswd, newPswd }).then(
      () => undefined,
    ),

  /**
   * 设置 / 清空审核或支付口令：`loginPswd` 是当前登录口令的一次摘要，用于确认本人；
   * `newPswd` 传 `null` 表示清空（审核口令清空后高危校验回退登录口令）。
   * 这两套口令不影响登录，成功后不需要重新登录。
   */
  changeAuxPassword: (
    kind: 'audit' | 'pay',
    loginPswd: string,
    newPswd: string | null,
  ): Promise<void> =>
    admRequest<unknown>('POST', `/adm/auth/change-${kind}-password`, {
      loginPswd,
      newPswd,
    }).then(() => undefined),

  /** 头像上传到 OSS 的 img 桶，返回库里保存的规范预览路径 */
  uploadAvatar: async (file: File): Promise<string> => {
    const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? ''
    const form = new FormData()
    form.append('fileName', ext ? `avatar-${Date.now()}.${ext}` : `avatar-${Date.now()}`)
    // OSS 逐字段读取接口约定：文件 part 必须最后追加
    form.append('file', file)
    const headers = new Headers(authHeaders())
    headers.set('X-User-Id', getOperatorId())

    let res: Response
    try {
      res = await fetch(`${OSS_API_BASE}/oss/file/upload/img`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: form,
      })
    } catch (error) {
      throw new ApiError(`连不上对象存储：${(error as Error).message}`, 0)
    }
    const text = await res.text()
    let payload: RoBody<{ previewUrl?: string }> | undefined
    try {
      payload = text ? (JSON.parse(text) as RoBody<{ previewUrl?: string }>) : undefined
    } catch {
      throw new ApiError(text.slice(0, 200) || `HTTP ${res.status}`, res.status)
    }
    if (!res.ok || !isOk(payload)) {
      throw new ApiError(payload?.msg || `头像上传失败（HTTP ${res.status}）`, res.status)
    }
    const preview = payload?.extra?.previewUrl
    if (!preview) throw new ApiError('头像已上传，但对象存储没有返回预览地址', res.status)
    if (/^https?:\/\//i.test(preview)) return preview
    return `${OSS_API_BASE}${preview.startsWith('/') ? preview : `/${preview}`}`
  },
}
