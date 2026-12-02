# uiam 数据模型

## 文件

| 文件 | 作用 |
|---|---|
| `uiam.ldm` | PowerDesigner 逻辑模型：实体、属性、Identifier、关系 |
| `uiam-pgsql.pdm` | PostgreSQL 物理模型：表、列、主键、唯一约束、索引、外键 |
| `create-table-pgsql.sql` | 由物理模型生成的建库基线；新库按它初始化 |
| `check_model.py` | 校验模型、基线 SQL、增量迁移三者一致 |

模型是**唯一事实源**。`doc/uiam-data-model.md` 只解释设计取舍，字段和约束以模型为准。

## 改表结构的顺序

1. 在 PowerDesigner 打开 `uiam.ldm`，改逻辑模型。需要唯一性的地方用 Identifier 表达。
2. 生成/更新 `uiam-pgsql.pdm`，补齐 PostgreSQL 类型、索引名、外键和默认值。
3. 由物理模型生成 `create-table-pgsql.sql`。
4. 最后写 `uiam-svr/migrations/pgsql/` 的增量迁移，只用于把**已经跑过的库**收敛到新设计。
5. 跑 `python3 model/check_model.py`。

不要反过来先写迁移、再补模型：迁移是执行历史，不是设计来源。也不要直接改
`create-table-pgsql.sql`，下次从模型生成会被覆盖。

## 本地钩子

仓库带 `.githooks/pre-commit`。新克隆后启用一次：

```sh
git config core.hooksPath .githooks
```

钩子会在提交前跑 `model/check_model.py`；CI 还会再跑一次，并额外检查
「迁移文件变了但 `model/` 没变」的情况。

## 当前基线

2026-12-02 补建模型时，按迁移重建了当前真实结构，包含：

- 6 张表：`uiam_gateway`、`uiam_gateway_listener`、`uiam_gateway_route`、
  `uiam_gateway_balancer`、`uiam_gateway_release`、`uiam_user_pref`
- 后续迁移新增的 `uiam_gateway.auth_json`、`uiam_gateway_route.auth` /
  `timeout_json` / `limit_json`、`uiam_gateway_release.remark`
- 5 个非主键索引与 4 个外键

模型注释里的 `@len` / `@range` / `@enum` 由
`robotech-rs/tools/model_comment/sync.py` 从 DTO 同步；改 DTO 值域后跑：

```sh
python3 ../robotech-rs/tools/model_comment/sync.py --repo . --write
python3 ../robotech-rs/tools/model_comment/sync.py --repo . --check
```
