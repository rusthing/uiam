//! # OSS 内部客户端
//!
//! 站点图标由浏览器直传 oss-rs，配置表只保存预览地址。登录页尚未建立会话时
//! 浏览器无法直接通过需要认证的 OSS 路由读取图片，因此 uiam 提供一个只读取
//! 站点图标的公开出口，内部经服务发现请求 OSS。
//!
//! 这里不转发浏览器 Cookie，也不接受任意 OSS 地址；调用方先校验对象 ID 与
//! 图片扩展名，避免把该接口变成通用文件代理。

use arc_swap::ArcSwap;
use axum::http::{HeaderMap, HeaderValue};
use robotech::api_client::ApiClientConfig;
use robotech::cst::user_id_cst::USER_ID_HEADER_NAME;
use robotech::micro_svc::FeignApiClient;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

static OSS_CLIENT: LazyLock<ArcSwap<Option<Arc<FeignApiClient>>>> =
    LazyLock::new(|| ArcSwap::new(Arc::new(None)));

/// 重建 OSS 客户端；未配置 `[api.oss]` 时清空旧实例。
pub async fn setup_oss_client(config: &HashMap<String, ApiClientConfig>) {
    let Some(client_config) = config.get("oss") else {
        OSS_CLIENT.store(Arc::new(None));
        return;
    };
    let client = Arc::new(FeignApiClient::new(client_config.clone()).await);
    OSS_CLIENT.store(Arc::new(Some(client)));
}

/// 读取图片字节。`preview_path` 形如 `/oss/file/preview/123.png`。
pub async fn preview(preview_path: &str) -> Result<Vec<u8>, anyhow::Error> {
    let guard = OSS_CLIENT.load();
    let client = guard
        .as_ref()
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("未配置 OSS 客户端 [api.oss]"))?;

    let mut headers = HeaderMap::new();
    // OSS 下载本身不使用这个身份做鉴权，但保持内部调用的审计头完整。
    headers.insert(USER_ID_HEADER_NAME, HeaderValue::from_static("0"));
    let bytes = client
        .get_bytes::<()>(preview_path, None, Some(&headers))
        .await?;
    Ok(bytes)
}
