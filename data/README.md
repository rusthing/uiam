# uiam 应用与权限声明

`uiam-svr` 的路由、权限点、菜单与分组都从这里的 JSONL 声明而来，`perm-sync`
读它们校验后写库，网关鉴权与 adm 权限树都以此为准。**代码改了路由，这里必须同步改**，
否则网关判「路径未登记」，权限树里也没有对应操作。

## 文件

| 文件 | 内容 |
| --- | --- |
| `meta.jsonl` | 服务名（`uiam-svr`），perm-sync 用它把路由归属到服务 |
| `app.jsonl` | 三个桌面应用：`gateway` 网关配置 / `api` 接口速查 / `settings` 系统设置 |
| `group.jsonl` | 三棵权限分组树，一级分组编码即应用根分组 |
| `perm.jsonl` | 权限点：`s` 是九位分组名（主体），`o` 是操作类型 |
| `route.jsonl` | 每条接口一条：`m` 方法、`p` 路径模板、`a` 访问策略、`g` 九位分组 |
| `whitelist.jsonl` | 认证白名单；uiam 没有匿名接口，留空 |

## 分组树

应用 → 三位一级分组 → 六位域 → 九位主体（权限点主体 = 九位分组名）：

- `011` 网关配置
  - `011001` 网关定义：`011001001` 网关实例、`011001002` 网关导入
  - `011002` 网关流量：`011002001` 监听器、`011002002` 负载均衡器、`011002003` 网关路由
  - `011003` 网关发布：`011003001` 发布单
- `014` 接口速查
  - `014001` 接口凭证：`014001001` 开放凭证
  - `014002` 接口定义：`014002001` 开放路由、`014002002` 开放规则
  - `014003` 接口观测：`014003001` 调用日志、`014003002` 在线调试
- `015` 系统设置
  - `015001` 通用设置：`015001001` 个人偏好、`015001002` 站点、`015001003` 桌面组件

`gateway` / `api` / `settings` 是 uiam 桌面里的窗口，不是承载壳里的导航树，
因此这三个应用不声明 `menu.jsonl`：桌面应用目录来自 `adm_app`，窗口内的导航由
uiam-web 自己的 `BUILTIN_APPS` 渲染。

**跨树引用**：`/uiam/widgets/layout`、`/uiam/widgets/layout/manage`、`PUT /uiam/widgets/layout`
属于「桌面布局」这个概念，声明在 adm 树的 `001005014`（与 `GET /adm/role/options/desktop-layout`
同域），因此 `g` 指过去而不在本文件重复建组——同一概念只在一个地方声明，避免出现两套
同名权限、URN 被来回重指。`015001003 桌面组件` 只保留组件清单与注册（`GET /uiam/widgets`、
`POST /uiam/widgets/register`）。

## 改路由时的顺序

```bash
# 1. 路由事实：宏注册清单，打印出来对照
cargo test -p uiam-svr --test perm_coverage -- --nocapture

# 2. 硬门禁：data/route.jsonl 必须与代码双向相等
cargo test -p uiam-svr --test perm_coverage

# 3. 全量静态校验（含其它应用数据目录），再用 perm-sync 落库
perm-sync --check-only --data-dir .../uiam/data --data-dir .../adm-rs/data ...
```

新增 authz 路由时，`g` 必须是已有的九位分组，且该分组下要有对应的
`(主体, 操作类型)` 权限点，否则 `perm-sync --check-only` 直接报错。
