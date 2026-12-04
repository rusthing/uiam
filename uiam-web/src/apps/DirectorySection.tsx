/**
 * 设置页的「应用目录」：说明当前生效的是哪份清单。
 *
 * 只读——应用定义在 adm「应用管理」，这里不做增删改。存在的意义是回答一个
 * 排查问题时的第一句话：「我改的图标怎么没变？」→ 大概率是目录没拉到、
 * 或者那台机器上没有读目录的权限，桌面正回落内置清单。
 */
import { APPS, clientTypeLabel, useRegistryVersion } from './meta'
import { loadDirectory, useDirectory } from './directory'

export function DirectorySection() {
  const directory = useDirectory()
  // 目录生效时 APPS 会原地重建，订阅版本号才会重新统计
  useRegistryVersion()

  const byType = new Map<number, number>()
  for (const app of APPS) {
    const type = app.clientType ?? 1
    byType.set(type, (byType.get(type) ?? 0) + 1)
  }
  const breakdown = [...byType.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([type, n]) => `${clientTypeLabel(type)} ${n}`)
    .join('、')

  // 只有一种端的时候，分端明细和总数是同一个数字，不重复说一遍
  const summary =
    byType.size > 1
      ? `，共 ${APPS.length} 个（${breakdown}）`
      : `，共 ${APPS.length} 个`

  const statusText =
    directory.status === 'ready'
      ? `已从 adm 目录加载 ${directory.rows.length} 个应用`
      : directory.status === 'loading'
        ? '正在读取应用目录…'
        : directory.status === 'empty'
          ? '应用目录为空，当前使用内置清单'
          : directory.status === 'error'
            ? '应用目录读取失败，当前使用内置清单'
            : '尚未读取应用目录，当前使用内置清单'

  return (
    <>
      <div className="sec-label">应用目录</div>
      <p className="hint" style={{ marginTop: 0, marginBottom: 8 }}>
        桌面上的应用由 adm 定义、uiam 只负责渲染：叫什么、属于哪一端、点开去哪个地址、图标和顺序，
        都在 adm「应用管理」里改。{`当前 ${statusText}${summary}。`}
        {directory.error && (
          <>
            <br />
            失败原因：{directory.error}
          </>
        )}
      </p>
      <button
        className="btn btn-sm"
        onClick={() => void loadDirectory()}
        disabled={directory.status === 'loading'}
      >
        {directory.status === 'loading' ? '重载中…' : '重载应用目录'}
      </button>
    </>
  )
}
