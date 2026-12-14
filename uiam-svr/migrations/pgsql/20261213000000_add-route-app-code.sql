-- 路由增加桌面应用认证绑定（兼容已初始化的库）
--
-- 为空表示沿用原有路由行为；非空时保存 adm 应用的稳定编码。
-- 格式由发布校验统一检查，避免手工 SQL 写入的非法编码被直接推到网关。
alter table uiam_gateway_route add column if not exists app_code VARCHAR(50) null;

comment on column uiam_gateway_route.app_code is
'桌面应用认证绑定的应用编码
对应 adm 应用 code；为空 = 不启用应用级认证代理。仅允许小写字母、数字和连字符，长度 1~50';
