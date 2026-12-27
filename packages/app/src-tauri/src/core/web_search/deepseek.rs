//! DeepSeek 的独立 Search / Fetch API。仅把密钥加在固定官方端点，
//! 不跟随跳转、不把错误响应（可能回显请求内容）传进模型或日志。
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{net::IpAddr, time::Duration};
use tauri::AppHandle;

#[cfg(desktop)]
mod images;
#[cfg(desktop)]
pub use images::*;

pub(super) const SEARCH: &str = "https://api.deepseek.com/v1/tools/search";
const FETCH: &str = "https://api.deepseek.com/v1/tools/fetch";
const MAX_JSON_BYTES: usize = 8 * 1024 * 1024;

pub(super) fn key(app: &AppHandle, use_model_key: bool) -> Result<String, String> {
    let category = if cfg!(desktop) && use_model_key {
        "model-provider"
    } else {
        "web-search"
    };
    crate::core::secrets::get_secret(app, category, "deepseek")
        .map_err(|_| "读取 DeepSeek 密钥失败".to_string())?
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "请在设置中填写 DeepSeek 官方 API Key".into())
}

pub(super) fn query_text(input: &str) -> Result<&str, String> {
    let text = input.trim();
    if text.is_empty() || text.chars().count() > 10_000 {
        return Err("搜索词应为 1～10000 个字符".into());
    }
    Ok(text)
}

// 只向 DeepSeek 提交公开网址。保持原始字符串（尤其是签名链接），不拼接、不重写。
fn public_url(raw: &str) -> bool {
    if raw.chars().count() > 8192 || raw.contains(['\\', '\r', '\n', '\t']) {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(raw) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let host = host.trim_matches(['[', ']']).trim_end_matches('.');
    match host.parse::<IpAddr>().map(|ip| ip.to_canonical()) {
        Ok(IpAddr::V4(ip)) => {
            let [a, b, ..] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && (18..=19).contains(&b))
        }
        Ok(IpAddr::V6(ip)) => {
            let [prefix, subnet, ..] = ip.segments();
            prefix & 0xe000 == 0x2000 && (prefix, subnet) != (0x2001, 0x0db8)
        }
        Err(_) => {
            host.contains('.')
                && ![".localhost", ".local", ".lan", ".internal", ".home.arpa"]
                    .iter()
                    .any(|suffix| host.ends_with(suffix))
        }
    }
}

fn client() -> Result<reqwest::Client, String> {
    #[cfg(not(test))]
    let builder = crate::core::proxy::builder();
    #[cfg(test)]
    let builder = reqwest::Client::builder().no_proxy();
    builder
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| "无法创建 DeepSeek HTTP 客户端".into())
}

async fn limited_bytes(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "读取 DeepSeek 响应失败")?
    {
        if bytes.len() + chunk.len() > limit {
            return Err("DeepSeek 响应过大，已停止读取".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(super) async fn request<T: DeserializeOwned>(
    endpoint: &'static str,
    body: &serde_json::Value,
    key: &str,
) -> Result<T, String> {
    send_json(client()?.post(endpoint), body, key).await
}

async fn send_json<T: DeserializeOwned>(
    post: reqwest::RequestBuilder,
    body: &serde_json::Value,
    key: &str,
) -> Result<T, String> {
    let response = post.bearer_auth(key).json(body).send().await.map_err(|e| {
        if e.is_timeout() {
            "DeepSeek 请求超时"
        } else {
            "DeepSeek 请求失败，请检查网络和代理设置"
        }
    })?;
    let status = response.status();
    if !status.is_success() {
        let reason = match status.as_u16() {
            400 => "参数或内容不符合要求，请检查网址、搜索词或图片格式",
            401 | 403 => "请检查官方 API Key 和权限",
            402 => "账号余额不足",
            404 => "网页不可访问或没有可提取的正文",
            413 => "请求或图片过大",
            429 => "请求过于频繁，请稍后再试",
            _ => "服务暂不可用，请稍后再试",
        };
        return Err(format!("DeepSeek HTTP {status}：{reason}"));
    }
    serde_json::from_slice(&limited_bytes(response, MAX_JSON_BYTES).await?)
        .map_err(|_| "DeepSeek 响应格式异常".into())
}

#[derive(Deserialize, Serialize)]
pub struct WebPage {
    title: String,
    content: String,
}

#[tauri::command]
pub async fn web_fetch(
    app: AppHandle,
    url: String,
    use_model_key: bool,
) -> Result<WebPage, String> {
    if !public_url(&url) {
        return Err("只支持不含账号密码的公开 HTTP/HTTPS 网页地址".into());
    }
    let page: WebPage = request(
        FETCH,
        &serde_json::json!({ "url": url }),
        &key(&app, use_model_key)?,
    )
    .await?;
    if page.content.trim().is_empty() {
        return Err("DeepSeek 未提取到网页正文".into());
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 单次回环服务，校验实际 HTTP 序列化与错误边界。测试不接触保管箱或外网。
    pub(super) async fn reply(
        status: &str,
        body: &'static [u8],
    ) -> (String, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/fixture", listener.local_addr().unwrap());
        let header = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let task = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut request = String::new();
            let mut len = 0;
            loop {
                let mut line = String::new();
                assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
                request.push_str(&line);
                if line == "\r\n" {
                    break;
                }
                if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = n.trim().parse().unwrap();
                }
            }
            let mut bytes = vec![0; len];
            reader.read_exact(&mut bytes).await.unwrap();
            request.push_str(std::str::from_utf8(&bytes).unwrap());
            let socket = reader.get_mut();
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            request
        });
        (url, task)
    }

    #[tokio::test]
    async fn fetch_request_and_private_errors() {
        let payload = serde_json::json!({"url":"https://docs.example.org/图?view=1"});
        let http = client().unwrap();
        let (url, received) = reply(
            "200 OK",
            r##"{"title":"标题","content":"# 原文"}"##.as_bytes(),
        )
        .await;
        let page: WebPage = send_json(http.post(url), &payload, "fixture")
            .await
            .unwrap();
        assert_eq!(page.title, "标题");
        assert_eq!(page.content, "# 原文");
        let raw = received.await.unwrap();
        let (headers, body) = raw.split_once("\r\n\r\n").unwrap();
        assert!(headers.starts_with("POST /fixture "));
        assert!(headers
            .to_lowercase()
            .contains("authorization: bearer fixture"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body).unwrap(),
            payload
        );
        for status in [
            "401 Unauthorized",
            "402 Payment Required",
            "429 Too Many Requests",
            "307 Temporary Redirect\r\nLocation: /other",
        ] {
            let (url, received) = reply(status, b"private-error fixture").await;
            let err = send_json::<WebPage>(http.post(url), &payload, "fixture")
                .await
                .err()
                .unwrap();
            assert!(
                err.contains(&status[..3])
                    && !err.contains("private-error")
                    && !err.contains("fixture")
            );
            received.await.unwrap();
        }
    }

    #[test]
    fn queries_count_unicode_not_bytes() {
        let long = "汉".repeat(10_000);
        assert_eq!(query_text(&long).unwrap(), long);
        assert!(query_text(&(long + "文")).is_err());
        assert!(query_text("   ").is_err());
    }

    #[test]
    fn public_urls_only() {
        assert!(public_url("https://www.example.com/书?u=x%20y"));
        for url in [
            "data:image/png;base64,xxx",
            "file:///tmp/a",
            "https://me:pass@a.com",
            "http://127.1",
            "http://[::1]/",
            "https://[::ffff:127.0.0.1]/",
            "http://localhost.",
            "http://169.254.169.254",
            "https://192.168.1.5",
            "http://a.local",
            "https://dev.internal",
        ] {
            assert!(!public_url(url), "{url}");
        }
        assert!(!public_url(&format!("https://a.com/{}", "a".repeat(8192))));
    }
}
