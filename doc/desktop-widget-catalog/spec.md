# uiam 桌面 widget 目录与布局 — 规格

## 1. 目标

把 `uiam-web` 里写死的 widget 定义搬到 uiam 数据库，支持**各应用注册**；桌面布局分「默认 / 指定角色」两份维护在 uiam 数据库；用户自己摆过的桌面始终优先。

优先级（从高到低）：

1. **用户桌面配置**：`uiam_user_pref[uiam-desktop]`，用户拖动/添加/删除/改尺寸后写入；
2. **角色布局**：`uiam_widget_layout.role_id = 当前用户角色 ID`，多角色取 adm 返回顺序的第一份启用布局；
3. **默认布局**：`uiam_widget_layout.role_id = 0`。

「恢复默认布局」= 删除用户自己的 `uiam-desktop`，回到角色布局或默认布局；不再把默认坐标写进个人偏好。

角色由 **uiam-svr 查 adm**（`/adm/auth/me`，透传浏览器 Cookie）；adm 不可达、未登录或无角色时回落到默认布局，桌面不报错。

## 2. 数据模型

### 2.1 `uiam_widget` — widget 定义（带来源）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | INT8 PK | |
| source | VARCHAR(32) | 来源：`uiam` 内置；其余为应用编码，如 `adm` / `dtw` |
| app_code | VARCHAR(64) NULL | 应用编码；`source=uiam` 时为空 |
| widget_code | VARCHAR(64) | 来源内唯一编码，如 `clock` |
| name | VARCHAR(64) | 展示名 |
| description | VARCHAR(255) | 一句话说明 |
| category | VARCHAR(32) | 小组件中心分类 |
| render_type | VARCHAR(16) | `builtin` / `iframe` / `data` / `placeholder` |
| render_target | VARCHAR(512) NULL | iframe 地址，或 widget-data 端点键 |
| default_size | VARCHAR(8) | `small` / `medium` / `large` / `xl` |
| sizes | VARCHAR(64) | 允许尺寸，逗号分隔 |
| perm_urn | VARCHAR(128) NULL | 有值时按当前用户权限 URN 过滤 |
| sort_order | INT4 | 小组件中心排序 |
| enabled | BOOL | 停用后不下发、布局中的旧行自动跳过 |
| remark | VARCHAR(255) NULL | |
| 审计 5 字段 | | |

唯一键 `(source, widget_code)`；索引 `(source, enabled, sort_order)`。
应用注册 = 按 `(source, widget_code)` upsert；`uiam` 来源只允许内置初始化脚本写入，接口拒绝外部覆盖。

### 2.2 `uiam_widget_layout` — 默认 / 角色布局

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | INT8 PK | |
| role_id | INT8 | `0` = 默认布局；非 0 = adm 角色 ID（跨库引用，无外键） |
| role_name | VARCHAR(128) NULL | 冗余展示名，adm 角色改名后下次保存刷新 |
| name | VARCHAR(64) | 布局名 |
| items | TEXT | JSON 数组：`[{source,code,size,x,y}]` |
| version | INT4 | 布局格式版本，当前 1 |
| enabled | BOOL | |
| remark | VARCHAR(255) NULL | |
| 审计 5 字段 | | |

唯一键 `(role_id)`；索引 `(role_id, enabled)`。

## 3. 渲染方案对比与并存口径

| 方案 | 优点 | 缺点 | 适用 |
| --- | --- | --- | --- |
| `builtin` 内置组件 | 交互与信息密度最好；复用现有 12 个组件 | 新应用要改 uiam-web 代码 | uiam 自带时钟/天气/网关卡片 |
| `data` 数据端点 | 各服务按统一 `widget-data` 契约出数；卡片样式统一、失败可单卡降级 | 只适合 KPI/列表类，复杂交互受限 | 应用注册统计/待办卡片 |
| `iframe` 应用页面 | 应用零改造即可注册；交互完全由应用负责 | 重、样式割裂、需处理主题与消息 | 已有完整页面适合当卡片 |
| `placeholder` 仅元数据 | 注册成本最低；先让卡片出现在中心与布局里 | 没有内容，只能显示「暂无渲染器」 | 先注册后补渲染的应用 |

**四者并存**：`render_type` 由注册方声明，前端按类型分派；`data` 与 `iframe` 不需要改 uiam-web 就能接入新 widget，内置组件继续走专属渲染。未知 `render_type` 按 `placeholder` 处理，绝不让整屏桌面崩掉。

## 4. 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/uiam/widgets` | 当前用户可见的 widget 定义（已过滤停用/权限） |
| POST | `/uiam/widgets/register` | 应用按来源注册/更新 widget 定义 |
| GET | `/uiam/widgets/layout` | 生效布局：`{source, roleId, roleName, items}`；`source` 为 `user` / `role` / `default` |
| GET | `/uiam/widgets/layout/manage?roleId=X` | 指定 `roleId` 的原始布局（编辑用，不吃用户偏好与角色优先级）；没配过返回 `null`；需要“桌面布局/query” |
| PUT | `/uiam/widgets/layout` | 维护默认/角色布局（按 `roleId`，0=默认）；需要“桌面布局/modify” |

角色选项由 adm 专用接口 `GET /adm/role/options/desktop-layout` 提供，只返回启用角色的
`id/name/sortOrder`，并要求“桌面布局/query”；不要求调用者拥有完整的 `/adm/role/list`
角色管理权限。`roleId` 在 JSON 与查询参数中使用字符串形式的 U64，避免雪花 ID 经 JS
`Number` 丢精度。

权限口径：

- 个人桌面编辑、读取自己的生效布局只要求登录，不新增权限点；
- “桌面布局/query”：读取默认/角色布局与角色选项，可只读预览；
- “桌面布局/modify”：保存默认/角色布局；必须同时具有查询权限才能进入管理作用域；
- 初始仅角色 1、2 授予查询和修改，角色 5 不自动获得；后续在角色权限页按需分配；
- uiam-svr 对管理读取/保存做最终 URN 校验，adm 不可达时 fail-closed；普通生效布局
  仍按原有降级逻辑处理。

沿用 `X-User-Id`；写接口审计也落在这个 ID 上。Cookie 用于向 adm 取角色与权限。
两条 `/uiam/widgets/**` URN 只作为 adm 权限标识和 uiam 服务内鉴权依据，不写入
`adm_route_registry`；uiam 全量接入网关权限注册前，避免只登记少量路由导致其他
uiam 接口被网关按“未受控”处理。

## 5. 前端改动

- 启动读本地 `uiam-desktop`：有值 → 直接用（用户配置优先）；无值 → 请求生效布局，仅在内存中使用。
- 首次拖动/添加/改尺寸 → 写 `uiam-desktop` 并同步远端，此后以用户配置为准；「恢复默认布局」删除该 key。
- 小组件中心、卡片标题/描述/分类/尺寸/排序全部以数据库定义为准；内置 `WidgetBody` 继续按 code 分派，其余按 `render_type` 走 `data` / `iframe` / `placeholder`。
- 后端不可达时：保留当前内置定义与本地布局的降级路径，桌面不空白。

## 6. 角色/默认布局的管理界面口径

不另建 adm 首页配置页那样的独立管理页。沿用现有桌面编辑：管理员进入编辑态后，
桌面底部一条作用域切换栏（个人 / 默认 / 角色下拉），拖动、增删、改尺寸全部复用同一套
交互与吸附逻辑。

- **个人**：改动即时写 `uiam-desktop` 偏好，仍是最优先；「恢复服务端布局」清除个人配置。
- **默认 / 角色**：需要“桌面布局/query”。选作用域时读
  `GET /uiam/widgets/layout/manage?roleId=X` 当草稿（没配过则以服务端默认布局为模板）；
  有“桌面布局/modify”时拖动只改内存草稿，点「保存布局」才走
  `PUT /uiam/widgets/layout`；只有查询权限时隐藏编辑控件并显示“只读”。
  未保存时切作用域、完成或 Esc 退出会二次确认；「放弃改动」重读服务端原始布局。
  角色布局仅对没有个人桌面配置的成员生效，不批量清除成员已有个人布局。
  保存已有布局不会改变其 `enabled` 状态，避免编辑内容时意外重新启用已停用布局。

落盘格式统一为 `{source, code, size, x, y}`。个人配置始终优先，角色/默认布局只在没有
个人配置时生效；编辑角色/默认布局不会写个人偏好，管理员自己的桌面不受影响。

## 7. 明确不做

- 不做远端下发 JS 代码执行（XSS / 供应链风险）。
- 不在 uiam 库里复制 adm 角色表；只存 role_id 与冗余名称。
- 不改 adm-rs / syn 的服务代码。
