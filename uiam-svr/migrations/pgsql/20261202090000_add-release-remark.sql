-- 发布记录增加备注列（兼容已初始化的库）
--
-- 设计来源：model/uiam.ldm / model/uiam-pgsql.pdm 的 uiam_gateway_release.remark。
-- 本文件只负责把已跑过的库收敛到模型；新库直接按 model/create-table-pgsql.sql 初始化。
-- 发布时允许填一句「这次改了什么」，回看历史时不用只靠 diff 猜。
-- 200 字与实例的 remark 列保持一致，足够写清一次变更的来由。
alter table uiam_gateway_release add column if not exists remark VARCHAR(200) null;

comment on column uiam_gateway_release.remark is
'发布备注
发布时填写的一句话说明；回滚记录自动写「回滚自 vX」';
