//! 图片搜索返回临时链接，7 天后失效。只在用户打开结果、模型看图或回答实际
//! 引用时按 ID 读取并缓存。模型既不接触签名链接，也不能借此接口指定下载地址。
use super::{client, key, limited_bytes, public_url, query_text, request, SEARCH};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::VecDeque, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};

const MAX_IMAGE_BYTES: usize = 12 * 1024 * 1024;
const MAX_PENDING: usize = 256;
static LINKS: Mutex<VecDeque<(String, Vec<String>)>> = Mutex::new(VecDeque::new());

#[derive(Serialize, Deserialize)]
pub struct Region {
    x_min: f64,
    y_min: f64,
    x_max: f64,
    y_max: f64,
}

#[derive(Serialize, Deserialize, Default)]
pub struct QueryImage {
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    region: Option<Region>,
}

fn search_body(
    query: Option<&str>,
    image: Option<QueryImage>,
    count: usize,
) -> Result<Value, String> {
    let mut body = json!({ "count": count.clamp(1, 6), "type": "text_to_image" });
    if let Some(text) = query {
        body["query"] = json!(query_text(text)?);
    }
    if let Some(image) = image {
        match (&image.url, &image.base64) {
            (Some(url), None) if public_url(url) => {}
            (None, Some(data))
                if !data.is_empty()
                    && data.len() <= (32 * 1024 * 1024usize).div_ceil(3) * 4
                    && data
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/' | b'=')) => {}
            _ => return Err("请提供一张有效的公开图片或本地图片".into()),
        }
        if let Some(r) = &image.region {
            if !(0.0 <= r.x_min
                && r.x_min < r.x_max
                && r.x_max <= 1.0
                && 0.0 <= r.y_min
                && r.y_min < r.y_max
                && r.y_max <= 1.0)
            {
                return Err("搜图区域必须位于图片内，且宽高均为正".into());
            }
        }
        body["type"] = json!("image_to_image");
        body["image"] = json!(image);
    } else if query.is_none() {
        return Err("请提供搜索词或查询图片".into());
    }
    Ok(body)
}

#[derive(Deserialize)]
struct SearchResponse {
    results: Option<Vec<Hit>>,
}

#[derive(Deserialize)]
struct Hit {
    url: String,
    title: Option<String>,
    snippet: Option<String>,
    summary: Option<String>,
    image: Option<Image>,
}

#[derive(Deserialize)]
struct Image {
    image_alt: Option<String>,
    url: Option<String>,
    thumbnail_url: Option<String>,
    originurl: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageResult {
    title: String,
    url: String,
    snippet: String,
    alt: String,
    image_ref: Option<String>,
    original_url: Option<String>,
}

fn map_hit(hit: Hit) -> Option<ImageResult> {
    let image = hit.image?;
    if !public_url(&hit.url) {
        return None;
    }
    // 只取搜索服务自己的原图/缩略图临时链接。第三方 originurl 只能由用户点击打开。
    let links: Vec<_> = [image.url, image.thumbnail_url]
        .into_iter()
        .flatten()
        .filter(|url| url.starts_with("https://") && public_url(url))
        .collect();
    let original_url = image.originurl.filter(|url| public_url(url));
    let image_ref = if links.is_empty() {
        original_url.as_ref()?;
        None
    } else {
        let id = uuid::Uuid::new_v4().simple().to_string()[..16].to_owned();
        let mut pending = LINKS.lock().unwrap_or_else(|e| e.into_inner());
        if pending.len() >= MAX_PENDING {
            pending.pop_front();
        }
        pending.push_back((id.clone(), links));
        Some(format!("#sr-web-{id}"))
    };
    let snippet = hit
        .snippet
        .filter(|s| !s.trim().is_empty())
        .or(hit.summary)
        .unwrap_or_default();
    Some(ImageResult {
        title: hit.title.unwrap_or_default().chars().take(180).collect(),
        url: hit.url,
        snippet: snippet.chars().take(350).collect(),
        alt: image
            .image_alt
            .unwrap_or_default()
            .chars()
            .take(200)
            .collect(),
        image_ref,
        original_url,
    })
}

#[tauri::command]
pub async fn image_search(
    app: AppHandle,
    query: Option<String>,
    image: Option<QueryImage>,
    max_results: usize,
    use_model_key: bool,
) -> Result<Vec<ImageResult>, String> {
    let body = search_body(query.as_deref(), image, max_results)?;
    let data: SearchResponse = request(SEARCH, &body, &key(&app, use_model_key)?).await?;
    Ok(data
        .results
        .unwrap_or_default()
        .into_iter()
        .filter_map(map_hit)
        .take(max_results.clamp(1, 6))
        .collect())
}

fn is_image(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"\xff\xd8\xff")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(&b"WEBP"[..]))
}

fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|c| c.is_ascii_hexdigit())
}

async fn load_image(dir: &std::path::Path, id: &str) -> Result<Vec<u8>, String> {
    if !valid_id(id) {
        return Err("无效的图片引用".into());
    }
    let file = dir.join(format!("web-{id}.img"));
    if let Ok(stat) = tokio::fs::symlink_metadata(&file).await {
        if stat.is_file() && stat.len() <= MAX_IMAGE_BYTES as u64 {
            if let Ok(bytes) = tokio::fs::read(&file).await {
                if is_image(&bytes) {
                    return Ok(bytes);
                }
            }
        }
    }
    let urls = LINKS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .find(|(key, _)| key == id)
        .map(|(_, urls)| urls.clone())
        .ok_or("图片未缓存或已过期，请打开来源页或重新搜图")?;
    let client = client()?;
    for url in urls {
        // 独立 GET，不带 API Key，不转发 cookie，不跟随跳转。
        let Ok(response) = client
            .get(url)
            .timeout(Duration::from_secs(15))
            .send()
            .await
        else {
            continue;
        };
        if !response.status().is_success() {
            continue;
        }
        let Ok(bytes) = limited_bytes(response, MAX_IMAGE_BYTES).await else {
            continue;
        };
        if !is_image(&bytes) {
            continue;
        }
        // 写缓存失败仍可显示本次图片。临时文件避免并发读取到半张图。
        if tokio::fs::create_dir_all(dir).await.is_ok() {
            let temp = dir.join(format!(".web-{}.tmp", uuid::Uuid::new_v4()));
            if tokio::fs::write(&temp, &bytes).await.is_ok()
                && tokio::fs::rename(&temp, &file).await.is_ok()
            {
                return Ok(bytes);
            }
            let _ = tokio::fs::remove_file(temp).await;
        }
        return Ok(bytes);
    }
    Err("原图与缩略图均不可用，请打开来源页".into())
}

#[tauri::command]
pub async fn read_web_image(app: AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "无法定位附件目录")?
        .join("attachments");
    Ok(tauri::ipc::Response::new(load_image(&dir, &id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_types_are_mutually_exclusive() {
        assert_eq!(
            search_body(Some(" 叶脉 "), None, 3).unwrap(),
            json!({"query":"叶脉","type":"text_to_image","count":3})
        );
        let url = "https://example.org/a.jpg";
        let image = |value| serde_json::from_value::<QueryImage>(value).unwrap();
        let by_url = search_body(None, Some(image(json!({"url": url}))), 10).unwrap();
        assert_eq!(
            by_url,
            json!({"type":"image_to_image","image":{"url":url},"count":6})
        );
        let input =
            json!({"base64": "YWJj", "region": {"x_min":0.0,"x_max":0.4,"y_min":0.5,"y_max":1.0}});
        let reverse = search_body(Some("结构"), Some(image(input.clone())), 2).unwrap();
        assert_eq!(reverse["image"], input);
        assert_eq!(reverse["query"], "结构");
        assert!(search_body(None, None, 1).is_err());
        for bad in [
            json!({"url":url,"base64":"YWJj"}),
            json!({"url":"file:///abc"}),
            json!({"base64":"data:image/jpeg;base64,YWJj"}),
            json!({}),
            json!({"url":url,"region":{"x_min":0.7,"x_max":0.3,"y_min":0,"y_max":1}}),
        ] {
            assert!(search_body(None, Some(image(bad)), 1).is_err());
        }
    }

    #[test]
    fn source_and_temporary_urls_are_distinct() {
        let hit = |image| {
            serde_json::from_value::<Hit>(json!({
                "image":image,"url":"https://source.example/page","summary":"网页摘要"
            }))
            .unwrap()
        };
        let item = map_hit(hit(
            json!({"url":null,"thumbnail_url":"https://cdn.example/a?sig=secret",
            "originurl":"https://source.example/original.png","image_alt":"图注"}),
        ))
        .unwrap();
        assert_eq!(item.alt, "图注");
        assert_eq!(item.snippet, "网页摘要");
        assert!(item.image_ref.as_ref().unwrap().starts_with("#sr-web-"));
        assert!(!serde_json::to_string(&item).unwrap().contains("sig=secret"));
        assert!(map_hit(hit(json!({"url":"http://localhost/abc"}))).is_none());
        assert!(
            map_hit(hit(json!({"originurl":"https://source.example/a"})))
                .unwrap()
                .image_ref
                .is_none()
        );
        assert!(!valid_id("../attachments/a"));
        assert!(!is_image(b"<svg></svg>"));
    }

    #[tokio::test]
    async fn cached_image_survives_loss_of_temporary_urls() {
        use super::super::tests::reply;
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let id = "0ab123456789abcd";
        let file = dir.join(format!("web-{id}.img"));
        const GIF: &[u8] =
            b"GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff,\0\0\0\0\x01\0\x01\0\0\x02\x02D\x01\0;";
        let (original, first) = reply("200 OK", b"<html>expired</html>").await;
        let (thumbnail, second) = reply("200 OK", GIF).await;
        LINKS
            .lock()
            .unwrap()
            .push_back((id.into(), vec![original, thumbnail]));
        assert_eq!(load_image(&dir, id).await.unwrap(), GIF);
        for request in [first.await.unwrap(), second.await.unwrap()] {
            assert!(request.starts_with("GET /fixture "));
            assert!(!request.to_lowercase().contains("authorization:"));
        }
        LINKS.lock().unwrap().retain(|(key, _)| key != id);
        assert_eq!(load_image(&dir, id).await.unwrap(), GIF);
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
