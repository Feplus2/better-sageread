use super::branches::{merge_histories, merge_saved_ids};
use super::models::{EditThreadPayload, NewThreadPayload, Thread, ThreadSummary};
use crate::core::state::AppState;
use serde_json;
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub async fn create_thread(
    payload: NewThreadPayload,
    state: State<'_, AppState>,
) -> Result<Thread, String> {
    let thread_id = Uuid::new_v4().to_string();
    let current_timestamp = chrono::Utc::now().timestamp_millis();
    let scope = payload.scope.unwrap_or_else(|| "book".to_string());

    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;

    sqlx::query(
        "INSERT INTO threads (id, book_id, metadata, title, messages, scope, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&thread_id)
    .bind(&payload.book_id)
    .bind(&payload.metadata)
    .bind(&payload.title)
    .bind(&payload.messages_json)
    .bind(&scope)
    .bind(current_timestamp)
    .bind(current_timestamp)
    .execute(pool)
    .await
    .map_err(|e| {
        eprintln!("Failed to create thread: {}", e);
        e.to_string()
    })?;

    let new_thread = Thread {
        id: thread_id,
        book_id: payload.book_id,
        metadata: payload.metadata,
        title: payload.title,
        messages: payload.messages_json,
        starred: false,
        scope,
        created_at: current_timestamp,
        updated_at: current_timestamp,
    };
    Ok(new_thread)
}

#[tauri::command]
pub async fn edit_thread(
    payload: EditThreadPayload,
    state: State<'_, AppState>,
) -> Result<Thread, String> {
    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;
    edit_thread_in_pool(payload, pool).await
}

async fn edit_thread_in_pool(
    payload: EditThreadPayload,
    pool: &sqlx::SqlitePool,
) -> Result<Thread, String> {
    // 分支切换、摘要、保存笔记和同步都可能同时更新同一行。加锁后读，整条路径在一次事务内切换。
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;

    let row = sqlx::query(
        "SELECT id, book_id, metadata, title, messages, starred, scope, created_at, updated_at FROM threads WHERE id = ?"
    )
    .bind(&payload.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        eprintln!("Failed to fetch existing thread: {}", e);
        "Thread not found".to_string()
    })?;

    let existing_thread = Thread {
        id: row.get("id"),
        book_id: row.get("book_id"),
        metadata: row.get("metadata"),
        title: row.get("title"),
        messages: row.get("messages"),
        starred: row.get::<i32, _>("starred") != 0,
        scope: row.get("scope"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    };

    let current_timestamp = chrono::Utc::now()
        .timestamp_millis()
        .max(existing_thread.updated_at.saturating_add(1));
    let new_title = payload.title.unwrap_or(existing_thread.title);
    let mut new_metadata = payload
        .metadata
        .unwrap_or_else(|| existing_thread.metadata.clone());
    // 同步合并可能只补入更早的分支，整行的 LWW 时间戳不变。旧窗口也不能把这些节点移除。
    let mut archive_replaced = false;
    if let Some(patch) = payload.metadata_patch {
        let mut metadata: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&new_metadata).map_err(|e| format!("对话元数据无法解析: {e}"))?;
        for (key, value) in patch {
            if key == "chatBranches" && metadata.get(&key).is_some_and(|old| old != &value) {
                archive_replaced = true;
            }
            if key == "mobileSavedMessageIds" && value.is_array() {
                merge_saved_ids(&mut metadata, value.as_array().unwrap());
            } else if value.is_null() {
                metadata.remove(&key);
            } else {
                metadata.insert(key, value);
            }
        }
        new_metadata = serde_json::to_string(&metadata).map_err(|e| e.to_string())?;
    }
    let new_messages = match payload.messages_json {
        // 会话打开期间收到同步或另一个窗口的写入，不能用旧快照抹掉另一条路径。
        Some(messages)
            if payload
                .base_updated_at
                .is_some_and(|base| base != existing_thread.updated_at || archive_replaced) =>
        {
            let (path, metadata) = merge_histories(
                (&messages, &new_metadata),
                (&existing_thread.messages, &existing_thread.metadata),
            )
            .ok_or("无法合并已变更的对话，请重新打开")?;
            new_metadata = metadata;
            path
        }
        Some(messages) => messages,
        None => existing_thread.messages,
    };
    let new_starred = payload.starred.unwrap_or(existing_thread.starred);

    sqlx::query(
        "UPDATE threads SET title = ?, metadata = ?, messages = ?, starred = ?, updated_at = ? WHERE id = ?",
    )
    .bind(&new_title)
    .bind(&new_metadata)
    .bind(&new_messages)
    .bind(if new_starred { 1 } else { 0 })
    .bind(current_timestamp)
    .bind(&payload.id)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        eprintln!("Failed to update thread: {}", e);
        e.to_string()
    })?;

    tx.commit().await.map_err(|e| e.to_string())?;
    let updated_thread = Thread {
        id: existing_thread.id,
        book_id: existing_thread.book_id,
        metadata: new_metadata,
        title: new_title,
        messages: new_messages,
        starred: new_starred,
        scope: existing_thread.scope,
        created_at: existing_thread.created_at,
        updated_at: current_timestamp,
    };

    Ok(updated_thread)
}

#[tauri::command]
pub async fn get_latest_thread_by_book_id(
    book_id: Option<String>,
    scope: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<Thread>, String> {
    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;

    // H2：续接按 scope 过滤——central（global）续接最近的全局对话（钉书线程 book_id 非空也覆盖）；
    // 阅读/论文（book）只续接本书自己的对话，不会拾取 central 钉到同书的线程（反之亦然）。
    let row_result = if scope.as_deref() == Some("global") {
        sqlx::query(
            "SELECT id, book_id, metadata, title, messages, starred, scope, created_at, updated_at FROM threads WHERE scope = 'global' ORDER BY updated_at DESC LIMIT 1"
        )
        .fetch_optional(pool)
        .await
    } else {
        sqlx::query(
            "SELECT id, book_id, metadata, title, messages, starred, scope, created_at, updated_at FROM threads WHERE book_id IS ? AND scope = 'book' ORDER BY updated_at DESC LIMIT 1"
        )
        .bind(&book_id)
        .fetch_optional(pool)
        .await
    }
    .map_err(|e| {
        eprintln!("Failed to fetch latest thread by book_id: {}", e);
        e.to_string()
    })?;

    if let Some(row) = row_result {
        let thread = Thread {
            id: row.get("id"),
            book_id: row.get("book_id"),
            metadata: row.get("metadata"),
            title: row.get("title"),
            messages: row.get("messages"),
            starred: row.get::<i32, _>("starred") != 0,
            scope: row.get("scope"),
            created_at: row.get("created_at"),
            updated_at: row.get("updated_at"),
        };
        Ok(Some(thread))
    } else {
        Ok(None)
    }
}

// 列表只统计当前可见对话，不把所有会话的候选回答、附件和工具结果传给前端。
const THREAD_SUMMARY_SELECT: &str = "
    SELECT id, book_id, title, starred, scope, created_at, updated_at,
           CASE WHEN json_valid(metadata)
                THEN json_remove(metadata, '$.chatBranches', '$.mobileBranches')
                ELSE metadata END AS metadata,
           CASE WHEN json_valid(messages) THEN json_array_length(messages) ELSE 0 END AS message_count
      FROM threads";

fn thread_summary(row: sqlx::sqlite::SqliteRow) -> ThreadSummary {
    ThreadSummary {
        id: row.get("id"),
        book_id: row.get("book_id"),
        metadata: row.get("metadata"),
        title: row.get("title"),
        message_count: row.get("message_count"),
        starred: row.get::<i32, _>("starred") != 0,
        scope: row.get("scope"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

#[tauri::command]
pub async fn get_threads_by_book_id(
    book_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ThreadSummary>, String> {
    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;

    let rows = sqlx::query(&format!(
        "{THREAD_SUMMARY_SELECT} WHERE book_id IS ? ORDER BY updated_at DESC"
    ))
    .bind(&book_id)
    .fetch_all(pool)
    .await
    .map_err(|e| {
        eprintln!("Failed to fetch threads by book_id: {}", e);
        e.to_string()
    })?;

    Ok(rows.into_iter().map(thread_summary).collect())
}

#[tauri::command]
pub async fn get_all_threads(state: State<'_, AppState>) -> Result<Vec<ThreadSummary>, String> {
    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;

    let rows = sqlx::query(&format!("{THREAD_SUMMARY_SELECT} ORDER BY updated_at DESC"))
        .fetch_all(pool)
        .await
        .map_err(|e| {
            eprintln!("Failed to fetch all threads: {}", e);
            e.to_string()
        })?;

    Ok(rows.into_iter().map(thread_summary).collect())
}

#[tauri::command]
pub async fn get_global_threads(state: State<'_, AppState>) -> Result<Vec<ThreadSummary>, String> {
    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;

    let rows = sqlx::query(&format!(
        "{THREAD_SUMMARY_SELECT} WHERE scope = 'global' ORDER BY updated_at DESC"
    ))
    .fetch_all(pool)
    .await
    .map_err(|e| {
        eprintln!("Failed to fetch global threads: {}", e);
        e.to_string()
    })?;

    Ok(rows.into_iter().map(thread_summary).collect())
}

#[tauri::command]
pub async fn get_thread_by_id(
    thread_id: String,
    state: State<'_, AppState>,
) -> Result<Thread, String> {
    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;

    let row = sqlx::query(
        "SELECT id, book_id, metadata, title, messages, starred, scope, created_at, updated_at FROM threads WHERE id = ?"
    )
    .bind(&thread_id)
    .fetch_one(pool)
    .await
    .map_err(|e| {
        eprintln!("Failed to fetch thread by id: {}", e);
        "Thread not found".to_string()
    })?;

    let thread = Thread {
        id: row.get("id"),
        book_id: row.get("book_id"),
        metadata: row.get("metadata"),
        title: row.get("title"),
        messages: row.get("messages"),
        starred: row.get::<i32, _>("starred") != 0,
        scope: row.get("scope"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    };

    Ok(thread)
}

#[tauri::command]
pub async fn delete_thread(thread_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let db_pool_guard = state.db_pool.lock().await;
    let pool = db_pool_guard.as_ref().ok_or("Database not initialized")?;

    let result = sqlx::query("DELETE FROM threads WHERE id = ?")
        .bind(&thread_id)
        .execute(pool)
        .await
        .map_err(|e| {
            eprintln!("Failed to delete thread: {}", e);
            e.to_string()
        })?;

    if result.rows_affected() == 0 {
        return Err("Thread not found".to_string());
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[tokio::test]
    async fn stale_window_preserves_synced_path_and_unrelated_metadata() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("CREATE TABLE threads (id TEXT PRIMARY KEY, book_id TEXT, metadata TEXT,
            title TEXT, messages TEXT, starred INTEGER, scope TEXT, created_at INTEGER, updated_at INTEGER)")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO threads VALUES ('t',NULL,?,'fixture',?,1,'global',1,20)")
            .bind(
                json!({"mobileSavedMessageIds":["m"],"conversationSummary":{"text":"common"}})
                    .to_string(),
            )
            .bind(json!([{"id":"q"},{"id":"mobile"}]).to_string())
            .execute(&pool)
            .await
            .unwrap();
        let edit = |data| serde_json::from_value::<EditThreadPayload>(data).unwrap();
        let updated = edit_thread_in_pool(
            edit(json!({
                "id":"t","base_updated_at":10,
                "messages_json":json!([{"id":"q"},{"id":"desktop"}]).to_string(),
                "metadata_patch":{"chatBranches":[],"mobileBranches":null}
            })),
            &pool,
        )
        .await
        .unwrap();
        let path: Value = serde_json::from_str(&updated.messages).unwrap();
        assert_eq!(path[1]["id"], "desktop");
        assert_eq!(path.as_array().unwrap().len(), 2);
        let note = edit_thread_in_pool(
            edit(json!({
                "id":"t","metadata_patch":{"mobileSavedMessageIds":["d"]}
            })),
            &pool,
        )
        .await
        .unwrap();
        let meta: Value = serde_json::from_str(&note.metadata).unwrap();
        assert_eq!(meta["chatBranches"][0]["id"], "mobile");
        assert_eq!(meta["chatBranches"][0]["metadata"]["parentMessageId"], "q");
        assert_eq!(meta["mobileSavedMessageIds"], json!(["m", "d"]));
        assert_eq!(meta["conversationSummary"]["text"], "common");
        assert_eq!(note.messages, updated.messages);
        assert!(note.starred);

        // 拉到的旧分支没有改变 updated_at。模拟仍认为没有分支的客户端在同一版本创建新分支。
        let switched = edit_thread_in_pool(edit(json!({
            "id":"t","base_updated_at":note.updated_at,
            "messages_json":json!([{"id":"q"},{"id":"copy"}]).to_string(),
            "metadata_patch":{"chatBranches":[{"id":"desktop","metadata":{"parentMessageId":"q"}}]}
        })), &pool).await.unwrap();
        let meta: Value = serde_json::from_str(&switched.metadata).unwrap();
        assert_eq!(meta["chatBranches"][0]["id"], "desktop");
        assert_eq!(meta["chatBranches"][1]["id"], "mobile");
        let summary = sqlx::query(THREAD_SUMMARY_SELECT)
            .map(thread_summary)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(summary.message_count, 2);
        let meta: Value = serde_json::from_str(&summary.metadata).unwrap();
        assert!(meta.get("chatBranches").is_none());
        assert_eq!(meta["mobileSavedMessageIds"], json!(["m", "d"]));
    }
}
