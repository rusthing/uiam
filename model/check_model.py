#!/usr/bin/env python3
"""校验 PowerDesigner 模型、模型基线 SQL 与增量迁移是否一致。

规则：模型是唯一设计源；迁移只能把已经跑过的库收敛到模型，不能反向成为设计源。
这个脚本跑在 CI 和 pre-commit 上，任何一项不一致都返回非零。
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path
from typing import Iterable

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / 'model'
LDM = MODEL / 'uiam.ldm'
PDM = MODEL / 'uiam-pgsql.pdm'
BASE_SQL = MODEL / 'create-table-pgsql.sql'
MIGRATIONS = ROOT / 'uiam-svr/migrations/pgsql'

CREATE_RE = re.compile(r"create\s+table\s+(\w+)\s*\(\s*\n(.*?)\n\);", re.I | re.S)
COL_RE = re.compile(r"(\w+)\s+([A-Z0-9]+(?:\s*\(\s*\d+\s*\))?)\s*(not null|null)?(?:\s+default\s+.*)?$", re.I)
PK_RE = re.compile(r"constraint\s+(\w+)\s+primary key\s*\(([^)]*)\)", re.I)
UK_RE = re.compile(r"constraint\s+(\w+)\s+unique\s*\(([^)]*)\)", re.I)
ALTER_COL_RE = re.compile(r"alter\s+table\s+(\w+)\s+add\s+column\s+if\s+not\s+exists\s+(\w+)\s+([A-Z0-9]+(?:\s*\(\s*\d+\s*\))?)\s*(not null|null)?", re.I)
ALTER_RENAME_RE = re.compile(r"alter\s+table\s+(\w+)\s+rename\s+column\s+(\w+)\s+to\s+(\w+)", re.I)
INDEX_RE = re.compile(r"create\s+index\s+(\w+)\s+on\s+(\w+)\s+using\s+btree\s*\(([^)]*)\)", re.I | re.S)

ENTITY_RE = re.compile(r'<o:Entity Id="(o\d+)">(.*?)</o:Entity>', re.S)
ENTITY_ATTR_RE = re.compile(r'<o:EntityAttribute Id="(o\d+)">(.*?)</o:EntityAttribute>', re.S)
TABLE_RE = re.compile(r'<o:Table Id="(o\d+)">(.*?)</o:Table>', re.S)
COLUMN_RE = re.compile(r'<o:Column Id="(o\d+)">(.*?)</o:Column>', re.S)
CODE_RE = re.compile(r'<a:Code>(.*?)</a:Code>', re.S)
NAME_RE = re.compile(r'<a:Name>(.*?)</a:Name>', re.S)
TYPE_RE = re.compile(r'<a:DataType>(.*?)</a:DataType>', re.S)
INDEX_BLOCK_RE = re.compile(r'<o:Index Id="o\d+">(.*?)</o:Index>', re.S)


class Problems:
    def __init__(self) -> None:
        self.errors: list[str] = []

    def add(self, msg: str) -> None:
        self.errors.append(msg)


def norm_type(t: str) -> str:
    base = re.sub(r'\s+', '', t).upper().split('(')[0]
    # 整型的长度（INT8(8)）只是 PowerDesigner 的显示写法，不参与比较
    if base in ('INT8', 'INT4', 'INT2', 'TEXT', 'BOOL'):
        return base
    if base == 'VARCHAR':
        n = re.search(r'\((\d+)\)', t)
        return f'VARCHAR({n.group(1)})' if n else 'VARCHAR'
    return base


def parse_schema(paths: Iterable[Path]) -> tuple[dict[str, dict[str, str]], set[str]]:
    """返回 {表: {列: 归一化类型}} 和迁移里出现的非主键索引名。"""
    tables: dict[str, dict[str, str]] = {}
    indexes: set[str] = set()
    for path in paths:
        text = path.read_text(encoding='utf-8')
        for m in CREATE_RE.finditer(text):
            name = m.group(1)
            cols = tables.setdefault(name, {})
            for line in m.group(2).splitlines():
                s = line.strip().rstrip(',')
                if not s or s.lower().startswith('constraint'):
                    continue
                cm = COL_RE.match(s)
                if cm:
                    cols[cm.group(1)] = norm_type(cm.group(2))
        for m in ALTER_COL_RE.finditer(text):
            tables.setdefault(m.group(1), {})[m.group(2)] = norm_type(m.group(3))
        for m in ALTER_RENAME_RE.finditer(text):
            cols = tables.setdefault(m.group(1), {})
            cols[m.group(3)] = cols.pop(m.group(2), '')
        for m in INDEX_RE.finditer(text):
            indexes.add(m.group(1))
    return tables, indexes


def parse_ldm() -> dict[str, dict[str, str]]:
    text = LDM.read_text(encoding='utf-8')
    out: dict[str, dict[str, str]] = {}
    for em in ENTITY_RE.finditer(text):
        body = em.group(2)
        code = CODE_RE.search(body)
        if not code:
            continue
        table = code.group(1)
        attrs = out.setdefault(table, {})
        for am in ENTITY_ATTR_RE.finditer(body):
            ac = CODE_RE.search(am.group(2))
            if ac:
                attrs[ac.group(1)] = ''
    return out


def parse_pdm() -> tuple[dict[str, dict[str, str]], set[str]]:
    text = PDM.read_text(encoding='utf-8')
    tables: dict[str, dict[str, str]] = {}
    indexes: set[str] = set()
    for tm in TABLE_RE.finditer(text):
        body = tm.group(2)
        code = CODE_RE.search(body)
        if not code:
            continue
        table = code.group(1)
        cols = tables.setdefault(table, {})
        for cm in COLUMN_RE.finditer(body):
            cb = cm.group(2)
            cc = CODE_RE.search(cb)
            ct = TYPE_RE.search(cb)
            if cc:
                cols[cc.group(1)] = norm_type(ct.group(1)) if ct else ''
    # 只收集表上的非主键索引；Key 也有 Name，不能混
    for tm in TABLE_RE.finditer(text):
        body = tm.group(2)
        table_code = CODE_RE.search(body)
        if not table_code:
            continue
        for im in INDEX_BLOCK_RE.finditer(body):
            nm = NAME_RE.search(im.group(1))
            if nm and nm.group(1).startswith('idx_'):
                indexes.add(nm.group(1))
    return tables, indexes


def compare_schema(problems: Problems, source: dict[str, dict[str, str]], target: dict[str, dict[str, str]], label: str) -> None:
    for table, cols in source.items():
        if table not in target:
            problems.add(f'{label} 缺表 {table}')
            continue
        for col, typ in cols.items():
            if col not in target[table]:
                problems.add(f'{label} 缺列 {table}.{col}')
            elif target[table][col] and target[table][col] != typ:
                problems.add(f'{label} 类型不一致 {table}.{col}: 迁移={typ} 模型={target[table][col]}')
    for table, cols in target.items():
        if table not in source:
            problems.add(f'{label} 多表 {table}（迁移里没有）')
            continue
        for col in cols:
            if col not in source[table]:
                problems.add(f'{label} 多列 {table}.{col}（迁移里没有）')


def compare_indexes(problems: Problems, migrations: set[str], pdm: set[str]) -> None:
    for name in sorted(migrations - pdm):
        problems.add(f'PDM 缺迁移里的索引 {name}')
    # 模型里可能有迁移没有的索引（例如后续补的优化），不强制报错；但提示出来方便人工看
    for name in sorted(pdm - migrations):
        print(f'[提示] PDM 有迁移没有的索引 {name}')


def check_files_exist(problems: Problems) -> None:
    for path in (LDM, PDM, BASE_SQL):
        if not path.exists():
            problems.add(f'缺少模型文件 {path.relative_to(ROOT)}')
        elif path.stat().st_size < 200:
            problems.add(f'模型文件过小，疑似占位 {path.relative_to(ROOT)}')
    if not MIGRATIONS.exists():
        problems.add('缺少迁移目录 uiam-svr/migrations/pgsql')


def check_diff(problems: Problems, diff_range: str) -> None:
    try:
        out = subprocess.check_output(['git', 'diff', '--name-only', diff_range], cwd=ROOT, text=True)
    except subprocess.CalledProcessError as e:
        problems.add(f'无法读取 git diff {diff_range}: {e}')
        return
    files = [line.strip() for line in out.splitlines() if line.strip()]
    migrations = [f for f in files if f.startswith('uiam-svr/migrations/pgsql/') and f.endswith('.sql')]
    models = [f for f in files if f.startswith('model/') and f.endswith(('.ldm', '.pdm', '.sql'))]
    if migrations and not models:
        problems.add(
            '迁移文件变了但 model/ 没变：表结构改动必须先在 PowerDesigner 改模型，'
            f'再生成基线 SQL 与迁移。本次迁移：{", ".join(migrations)}'
        )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--diff-range', help='额外检查这个 git diff 范围：迁移变了模型必须同时变')
    args = ap.parse_args()

    problems = Problems()
    check_files_exist(problems)
    if problems.errors:
        for e in problems.errors:
            print(f'[错误] {e}')
        return 1

    migration_schema, migration_indexes = parse_schema(sorted(MIGRATIONS.glob('*.sql')))
    base_schema, _ = parse_schema([BASE_SQL])
    ldm_schema = parse_ldm()
    pdm_schema, pdm_indexes = parse_pdm()

    compare_schema(problems, migration_schema, base_schema, 'model/create-table-pgsql.sql')
    compare_schema(problems, migration_schema, pdm_schema, 'model/uiam-pgsql.pdm')
    compare_schema(problems, migration_schema, ldm_schema, 'model/uiam.ldm')
    compare_indexes(problems, migration_indexes, pdm_indexes)

    if args.diff_range:
        check_diff(problems, args.diff_range)

    if problems.errors:
        print('\n模型与迁移不一致：')
        for e in problems.errors:
            print(f'  - {e}')
        print('\n先改 PowerDesigner 逻辑模型，再生成物理模型与 create-table-pgsql.sql；'
              '迁移只能用于收敛已跑过的库。')
        return 1
    print(f'OK：{len(migration_schema)} 张表、'
          f'{sum(len(v) for v in migration_schema.values())} 个列与模型一致。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
