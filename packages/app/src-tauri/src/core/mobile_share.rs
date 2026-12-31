use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

const SHARE_DIRECTORY: &str = "mobile-share-in";
const OPEN_EPUB_EVENT: &str = "mobile://open-epub-intent";

#[derive(Clone, Serialize)]
struct OpenEpubPayload {
    path: String,
}

fn is_epub_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("epub"))
}

fn claim_pending_files(pending: &Path, claimed: &Path) -> Result<Vec<PathBuf>, String> {
    if !pending.exists() {
        return Ok(Vec::new());
    }
    fs::create_dir_all(claimed).map_err(|error| error.to_string())?;
    let mut files = fs::read_dir(pending)
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && is_epub_file(path))
        .collect::<Vec<_>>();
    files.sort();

    let mut result = Vec::with_capacity(files.len());
    for source in files {
        let file_name = source
            .file_name()
            .ok_or_else(|| "EPUB 临时文件缺少文件名".to_string())?;
        let target = claimed.join(file_name);
        fs::rename(&source, &target).map_err(|error| error.to_string())?;
        result.push(target);
    }
    Ok(result)
}

fn share_directory(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|path| path.join(SHARE_DIRECTORY))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn mobile_take_pending_epub(app: AppHandle) -> Result<Vec<String>, String> {
    let root = share_directory(&app)?;
    let claimed = claim_pending_files(&root.join("pending"), &root.join("claimed"))?;
    let paths = claimed
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    for path in &paths {
        app.emit(
            OPEN_EPUB_EVENT,
            OpenEpubPayload { path: path.clone() },
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(paths)
}

#[tauri::command]
pub fn mobile_finish_open_epub_intent(app: AppHandle, path: String) -> Result<(), String> {
    let root = share_directory(&app)?.join("claimed");
    let canonical_root = root.canonicalize().map_err(|error| error.to_string())?;
    let target = PathBuf::from(path);
    let canonical_target = target.canonicalize().map_err(|error| error.to_string())?;
    if !canonical_target.starts_with(&canonical_root) || !is_epub_file(&canonical_target) {
        return Err("拒绝清理 Share-In 目录外的文件".to_string());
    }
    fs::remove_file(canonical_target).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn test_dir(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("better-sageread-{name}-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn epub_extension_is_case_insensitive() {
        assert!(is_epub_file(std::path::Path::new("book.epub")));
        assert!(is_epub_file(std::path::Path::new("book.EPUB")));
        assert!(!is_epub_file(std::path::Path::new("book.pdf")));
        assert!(!is_epub_file(std::path::Path::new("epub")));
    }

    #[test]
    fn pending_epub_files_are_claimed_once() {
        let root = test_dir("share-in");
        let pending = root.join("pending");
        let claimed = root.join("claimed");
        fs::create_dir_all(&pending).unwrap();
        fs::write(pending.join("a.epub"), b"epub").unwrap();
        fs::write(pending.join("ignored.txt"), b"text").unwrap();

        let first = claim_pending_files(&pending, &claimed).unwrap();
        assert_eq!(first, vec![claimed.join("a.epub")]);
        assert!(claimed.join("a.epub").exists());
        assert!(!pending.join("a.epub").exists());
        assert!(pending.join("ignored.txt").exists());
        assert!(claim_pending_files(&pending, &claimed).unwrap().is_empty());

        fs::remove_dir_all(root).unwrap();
    }
}
