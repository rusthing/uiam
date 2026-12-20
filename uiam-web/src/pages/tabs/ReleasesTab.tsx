/**
 * 发布历史：只增不改，线上恒等于版本号最大的那版。
 *
 * 回滚不是「把指针拨回去」，而是**把某版内容原样再推一次并生成新版本**。
 * 界面上的说法要跟这个一致，否则用户会以为回滚之后还能「回到未来」。
 */
import { useEffect, useMemo, useState } from 'react'
import { formatTime, relativeTime, shortChecksum } from '../../lib/format'
import { diffLines } from '../../lib/diff'
import type { Release } from '../../lib/types'
import { CodeView } from '../../components/CodeView'
import { DiffView } from '../../components/DiffView'
import { Badge, EmptyState, Spinner } from '../../components/ui/primitives'
import { Drawer, Modal, Section, cx } from '../../components/ui'
import { SpecTable, filterSpecRows, type SpecColumn } from '../../components/SpecTable'
import type { ColumnFilterValues } from '../../components/crud/column-filter'
import { IconDiff, IconEye, IconRefresh, IconUndo } from '../../components/icons'

type ViewMode = 'content' | 'diff'

/** 版本对比弹窗的初始选择；null 表示没打开 */
type CompareSelection = { baseId: string; targetId: string }

export function ReleasesTab({
  releases,
  loading,
  onRollback,
}: {
  releases: Release[]
  loading: boolean
  onRollback: (release: Release) => void
}) {
  const [viewing, setViewing] = useState<Release | null>(null)
  const [mode, setMode] = useState<ViewMode>('content')
  const [compare, setCompare] = useState<CompareSelection | null>(null)
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const latest = releases[0]

  /** 版本号从大到小；「上一版」按 version 找，不能按数组下标找 */
  const byVersion = useMemo(
    () => [...releases].sort((a, b) => b.version - a.version),
    [releases],
  )

  const openCompare = (target: Release) => {
    const older = byVersion.find((r) => r.version < target.version)
    // 拿最早的一版点「对比」时没有更老的版本，就退而和更新的一版比；
    // 方向会反过来，但总比按钮点下去没反应强。
    const newer = byVersion.find((r) => r.version > target.version)
    const base = older ?? newer
    if (!base) return
    setCompare({ baseId: base.id, targetId: target.id })
  }

  const openLatestCompare = () => {
    if (byVersion.length < 2) return
    setCompare({ baseId: byVersion[1].id, targetId: byVersion[0].id })
  }

  // 上一版按版本号取，不用数组下标：回滚产生的版本号是连续的，
  // 但历史里可能有「未推送」的记录，按下标会取错
  const previous = useMemo(
    () => (viewing ? releases.find((r) => r.version === viewing.version - 1) : undefined),
    [releases, viewing],
  )
  const diff = useMemo(
    () => (viewing && previous ? diffLines(previous.content, viewing.content) : []),
    [viewing, previous],
  )

  useEffect(() => {
    setMode('content')
  }, [viewing?.id])

  const columns: SpecColumn<Release>[] = useMemo(
    () => [
      {
        key: 'version',
        dataIndex: 'version',
        title: '版本',
        width: 116,
        fixed: 'left',
        filter: { type: 'number', required: true, placeholder: '版本号' },
        render: (value, release) => {
          const isLatest = latest?.id === release.id
          return (
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <Badge tone={isLatest ? 'accent' : 'neutral'}>v{Number(value)}</Badge>
              {isLatest && <span className="text-[11px] text-accent">线上</span>}
            </span>
          )
        },
      },
      {
        key: 'checksum',
        dataIndex: 'checksum',
        title: '摘要',
        width: 116,
        className: 'mono text-[11.5px] text-ink-soft',
        filter: { required: true, placeholder: '校验和包含…' },
        render: (value) => shortChecksum(String(value)),
      },
      {
        key: 'pushed',
        dataIndex: 'pushed',
        title: '状态',
        width: 96,
        filter: {
          options: [
            { value: 'true', label: '已推送' },
            { value: 'false', label: '未推送' },
          ],
        },
        render: (value) => (
          <Badge tone={value ? 'success' : 'warn'}>{value ? '已推送' : '未推送'}</Badge>
        ),
      },
      {
        key: 'createrId',
        dataIndex: 'createrId',
        title: '发布者',
        width: 100,
        className: 'text-ink-soft',
        filter: { required: false, placeholder: '用户 ID' },
        render: (value) => `#${String(value ?? '')}`,
      },
      {
        key: 'remark',
        dataIndex: 'remark',
        title: '备注',
        ellipsis: true,
        className: 'text-[12px] text-ink-soft',
        filter: { required: false, placeholder: '备注包含…' },
        render: (value) => (value ? String(value) : <span className="text-muted">—</span>),
      },
      {
        key: 'time',
        title: '时间',
        width: 250,
        className: 'whitespace-nowrap text-[12px] text-ink-soft',
        filter: { type: 'datetime', field: 'pushed_ms', placeholder: '推送时间' },
        render: (_value, release) => {
          const ms = release.pushedMs ?? release.createMs
          return (
            <>
              {formatTime(ms)}
              <span className="ml-1.5 text-muted">{relativeTime(ms)}</span>
            </>
          )
        },
      },
      {
        key: 'actions',
        title: '操作',
        width: 168,
        fixed: 'right',
        hideable: false,
        align: 'right',
        render: (_value, release) => {
          const isLatest = latest?.id === release.id
          return (
            <div className="flex justify-end gap-1">
              <button
                className="btn btn-ghost btn-sm !px-1.5"
                onClick={() => openCompare(release)}
                disabled={byVersion.length < 2}
                title={byVersion.length < 2 ? '至少需要两个版本才能对比' : '和其它版本对比'}
              >
                <IconDiff size={13} />
              </button>
              <button
                className="btn btn-ghost btn-sm !px-1.5"
                onClick={() => setViewing(release)}
                title="查看内容"
              >
                <IconEye size={13} />
              </button>
              <button
                className="btn btn-sm !px-2"
                onClick={() => onRollback(release)}
                disabled={isLatest}
                title={isLatest ? '这已经是线上版本' : '把这个版本原样重推一次'}
              >
                <IconUndo size={13} /> 回滚
              </button>
            </div>
          )
        },
      },
    ],
    [latest, byVersion],
  )

  const filtered = useMemo(
    () =>
      filterSpecRows(releases, columns, columnFilters, (release, key) => {
        if (key === 'time') return release.pushedMs ?? release.createMs
        return (release as unknown as Record<string, unknown>)[key]
      }),
    [releases, columns, columnFilters],
  )
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize)


  return (
    <>
      <Section
        title="发布历史"
        description="每次发布或回滚都会产生一条新版本，内容是当时推送的完整配置。"
        actions={
          <button
            className="btn btn-sm"
            onClick={openLatestCompare}
            disabled={byVersion.length < 2}
            title={byVersion.length < 2 ? '至少需要两个版本才能对比' : '对比任意两个版本'}
          >
            <IconDiff size={13} /> 版本对比
          </button>
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 px-5 py-10 text-[13px] text-muted">
            <Spinner label="加载中" />
          </div>
        ) : releases.length === 0 ? (
          <EmptyState
            title="还没有发布记录"
            description="点右上角「发布」把当前配置推上去，就会产生 v1。"
          />
        ) : (
          <div className="border-t border-line">
            <SpecTable<Release>
              pageKey="uiam.gateway.releases"
              columns={columns}
              dataSource={pageRows}
              rowKey="id"
              fill={false}
              sortable={false}
              columnFilters={columnFilters}
              onColumnFiltersChange={setColumnFilters}
              toolbarLeft={<Badge tone="neutral">{releases.length} 个版本</Badge>}
              pagination={{
                current: page,
                pageSize,
                total: filtered.length,
                showSizeChanger: true,
                onChange: (next, size) => {
                  if (size !== pageSize) {
                    setPageSize(size)
                    setPage(1)
                  } else {
                    setPage(next)
                  }
                },
              }}
              locale={{
                emptyText: (
                  <EmptyState
                    title="没有匹配的版本"
                    description="换个筛选条件，或清空表头漏斗。"
                  />
                ),
              }}
            />
          </div>
        )}
      </Section>

      <Drawer
        open={Boolean(viewing)}
        onClose={() => setViewing(null)}
        width={820}
        title={viewing ? `v${viewing.version} 的配置内容` : ''}
        subtitle={
          viewing && (
            <span className="flex flex-wrap items-center gap-2">
              <span className="mono">{viewing.checksum}</span>
              <span>·</span>
              <span>{formatTime(viewing.pushedMs ?? viewing.createMs)}</span>
              {viewing.pushed ? (
                <Badge tone="success">已推送</Badge>
              ) : (
                <Badge tone="warn">未推送</Badge>
              )}
              {viewing.remark && (
                <>
                  <span>·</span>
                  <span className="text-ink-soft">{viewing.remark}</span>
                </>
              )}
            </span>
          )
        }
        footer={
          <>
            <button className="btn" onClick={() => setViewing(null)}>
              关闭
            </button>
            {viewing && latest?.id !== viewing.id && (
              <button
                className="btn btn-primary"
                onClick={() => {
                  const target = viewing
                  setViewing(null)
                  onRollback(target)
                }}
              >
                <IconUndo size={13} /> 回滚到这一版
              </button>
            )}
          </>
        }
      >
        {viewing && (
          <div className="p-5 pt-3">
            <div className="mb-3 flex items-center gap-1">
              {(
                [
                  ['content', '全文'],
                  ['diff', '与上一版差异'],
                ] as Array<[ViewMode, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setMode(key)}
                  disabled={key === 'diff' && !previous}
                  className={cx(
                    'rounded-lg px-2.5 py-1 text-[12px] transition-colors',
                    mode === key
                      ? 'bg-brand-soft text-brand'
                      : 'text-ink-mute hover:bg-surface-hover hover:text-ink',
                    key === 'diff' && !previous && 'cursor-not-allowed opacity-40',
                  )}
                  title={key === 'diff' && !previous ? '这是第一版，没有可对比的上一版' : undefined}
                >
                  {label}
                </button>
              ))}
              {mode === 'diff' && previous && (
                <span className="ml-1.5 text-[11.5px] text-ink-mute">
                  v{previous.version} → v{viewing.version}
                </span>
              )}
            </div>
            {mode === 'content' || !previous ? (
              <CodeView code={viewing.content} maxHeight={9999} />
            ) : (
              <DiffView lines={diff} maxHeight={9999} />
            )}
          </div>
        )}
      </Drawer>

      <CompareModal
        open={Boolean(compare)}
        initial={compare}
        releases={byVersion}
        onClose={() => setCompare(null)}
      />
    </>
  )
}

function CompareModal({
  open,
  initial,
  releases,
  onClose,
}: {
  open: boolean
  initial: CompareSelection | null
  /** 按 version 倒序，下拉里先看到新版本 */
  releases: Release[]
  onClose: () => void
}) {
  const [baseId, setBaseId] = useState(initial?.baseId ?? '')
  const [targetId, setTargetId] = useState(initial?.targetId ?? '')

  useEffect(() => {
    if (open && initial) {
      setBaseId(initial.baseId)
      setTargetId(initial.targetId)
    }
  }, [open, initial?.baseId, initial?.targetId])

  const base = releases.find((r) => r.id === baseId)
  const target = releases.find((r) => r.id === targetId)
  const lines = useMemo(
    () => (base && target ? diffLines(base.content, target.content) : []),
    [base, target],
  )

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={960}
      title="版本对比"
      description="选两个版本，比较当时推送的完整配置。左边是基准，右边是对比版本。"
      footer={
        <button className="btn" onClick={onClose}>
          关闭
        </button>
      }
    >
      <div className="grid grid-cols-[1fr_44px_1fr] items-end gap-2">
        <label className="grid gap-1 text-[12px] text-ink-soft">
          基准版本
          <select
            className="input"
            value={baseId}
            onChange={(e) => setBaseId(e.target.value)}
          >
            {releases.map((r) => (
              <option key={r.id} value={r.id}>
                v{r.version} · {formatTime(r.pushedMs ?? r.createMs)}
                {r.remark ? ` · ${r.remark}` : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          className="btn btn-sm"
          onClick={() => {
            setBaseId(targetId)
            setTargetId(baseId)
          }}
          title="交换基准与对比版本"
        >
          <IconRefresh size={13} />
        </button>
        <label className="grid gap-1 text-[12px] text-ink-soft">
          对比版本
          <select
            className="input"
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
          >
            {releases.map((r) => (
              <option key={r.id} value={r.id}>
                v{r.version} · {formatTime(r.pushedMs ?? r.createMs)}
                {r.remark ? ` · ${r.remark}` : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      {base && target ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11.5px] text-ink-mute">
            <Badge tone="neutral">v{base.version}</Badge>
            <span className="mono">{shortChecksum(base.checksum)}</span>
            <span>→</span>
            <Badge tone="accent">v{target.version}</Badge>
            <span className="mono">{shortChecksum(target.checksum)}</span>
            {base.version === target.version && (
              <span className="text-warn">两侧是同一版本，差异会为空</span>
            )}
          </div>
          <div className="mt-3">
            <DiffView lines={lines} maxHeight={560} />
          </div>
        </>
      ) : (
        <p className="mt-4 text-[12.5px] text-ink-mute">请选择两个版本。</p>
      )}
    </Modal>
  )
}
