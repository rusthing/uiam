/*==============================================================*/
/* 路由级认证开关                                                 */
/*                                                              */
/* 网关是通用网关：默认谁都不验。只有这条路由显式打开，才会验签、  */
/* 才会注入 X-User-Id。                                            */
/*                                                              */
/* 默认 false（不认证）。管理面上「需要认证」是个显式动作，         */
/* 且实例级的 [auth] enabled 也要一起打开——两处缺一都不会验签。    */
/*==============================================================*/
alter table uiam_gateway_route
    add column if not exists auth BOOL not null default false;

comment on column uiam_gateway_route.auth is
'是否要求认证
默认 false：网关只转发、不验签、不注入 X-User-Id
置 true 后要求 Bearer 令牌，仍可被网关 [auth] 全局白名单豁免';
