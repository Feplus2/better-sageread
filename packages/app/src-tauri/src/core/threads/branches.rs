//! threads.messages 始终只含选中路径。metadata.chatBranches 保存其他节点，各节点用
//! metadata.parentMessageId 指向父消息。旧端、导出和模型都不会把互斥的回答当成连续历史。
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

type Metadata = Map<String, Value>;

fn id(message: &Value) -> Option<&str> {
    message.get("id")?.as_str().filter(|s| !s.is_empty())
}

struct History {
    path: Vec<Value>,
    hidden: Vec<Value>,
    metadata: Metadata,
}

impl History {
    fn read(messages: &str, metadata: &str) -> Option<Self> {
        let mut path: Vec<Value> = serde_json::from_str(messages).ok()?;
        let mut metadata: Metadata = serde_json::from_str(metadata).ok()?;
        let mut parent = Value::Null;
        let mut seen = HashSet::new();
        for message in &mut path {
            let key = id(message)?.to_owned();
            if !seen.insert(key.clone()) {
                return None;
            }
            if !message["metadata"].is_object() {
                message["metadata"] = json!({});
            }
            message["metadata"]["parentMessageId"] = parent;
            parent = Value::String(key);
        }
        let mut hidden = match metadata.remove("chatBranches") {
            Some(Value::Array(nodes)) => nodes,
            _ => Vec::new(),
        };
        hidden.retain(|m| id(m).is_some_and(|key| seen.insert(key.to_owned())));
        // 早期手机只记录了候选回答。后续消息的父节点是原来写在 messages 中的实际回答。
        if let Some(Value::Object(legacy)) = metadata.remove("mobileBranches") {
            for i in (0..path.len()).rev() {
                if path[i]["role"] != "assistant" {
                    continue;
                }
                let parent = path[i]["metadata"]["parentMessageId"].clone();
                let Some(record) = legacy.get(parent.as_str().unwrap_or(id(&path[i])?)) else {
                    continue;
                };
                let Some(variants) = record["variants"].as_array() else {
                    continue;
                };
                // 旧端在已分支的对话上新增候选时，保留之前的编号，新候选接在已有分支之后。
                let order = |m: &Value| m["metadata"]["branchOrder"].as_u64().unwrap_or(0);
                let mut max_order = hidden
                    .iter()
                    .filter(|m| m["metadata"]["parentMessageId"] == parent)
                    .map(order)
                    .max()
                    .map(|v| v.max(order(&path[i])));
                if max_order.is_none() {
                    path[i]["metadata"]["branchOrder"] = json!(variants.len());
                }
                let mut selected = None;
                for (index, variant) in variants.iter().enumerate() {
                    let Some(key) = id(variant) else { continue };
                    if variant["role"] != "assistant" || !variant["parts"].is_array() {
                        continue;
                    }
                    if Some(key) == id(&path[i]) {
                        if max_order.is_none() {
                            path[i]["metadata"]["branchOrder"] = json!(index);
                        }
                    } else if seen.insert(key.to_owned()) {
                        let mut node = variant.clone();
                        if !node["metadata"].is_object() {
                            node["metadata"] = json!({});
                        }
                        node["metadata"]["parentMessageId"] = parent.clone();
                        max_order = max_order.map(|v| v.saturating_add(1));
                        node["metadata"]["branchOrder"] = json!(max_order.unwrap_or(index as u64));
                        if record["selected"].as_u64() == Some(index as u64) {
                            selected = Some(node);
                        } else {
                            hidden.push(node);
                        }
                    }
                }
                if let Some(node) = selected {
                    let mut tail = path.split_off(i);
                    tail.append(&mut hidden);
                    hidden = tail;
                    path.push(node);
                }
            }
        }
        Some(Self {
            path,
            hidden,
            metadata,
        })
    }
}

fn partial(message: &Value) -> bool {
    message["metadata"]["interrupted"] == true
        || message["parts"].as_array().is_some_and(|parts| {
            parts.is_empty() || parts.iter().any(|part| part["state"] == "streaming")
        })
}

// 同一条消息的计时、工具结果瘦身等不构成分支。完整正文、附件或引用不同才保留另一版本。
fn content(message: &Value) -> Vec<&str> {
    message["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| match part["type"].as_str()? {
            "text" | "quote" => part["text"].as_str(),
            "file" => part["url"].as_str(),
            _ => None,
        })
        .collect()
}

fn conflict_id(key: &str, node: &Value) -> Option<String> {
    let identity = (node.pointer("/metadata/parentMessageId"), content(node));
    let digest = Sha256::digest(serde_json::to_vec(&identity).ok()?);
    Some(format!("{}-{:x}", key, digest))
}

/// 首选端决定显示路径及各分支最后选择。另一端的新节点只并入各自父节点下，不能排到首选路径尾部。
/// 纯追加时（如另一端完成了正在生成的回答）沿用更长路径。无法识别的旧记录交回旧合并逻辑。
pub(crate) fn merge_histories(
    preferred: (&str, &str),
    other: (&str, &str),
) -> Option<(String, String)> {
    let mut a = History::read(preferred.0, preferred.1)?;
    let b = History::read(other.0, other.1)?;
    let mut nodes = a.path;
    let visible = nodes.len();
    nodes.append(&mut a.hidden);
    let mut known: HashMap<String, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, m)| (id(m).unwrap().to_owned(), i))
        .collect();
    let mut aliases = HashMap::<String, String>::new();
    let mut append = true;
    let mut appended = Vec::new();
    let path_len = b.path.len();
    for (i, mut node) in b.path.into_iter().chain(b.hidden).enumerate() {
        let key = id(&node)?.to_owned();
        if let Some(parent) = node
            .pointer("/metadata/parentMessageId")
            .and_then(Value::as_str)
        {
            if let Some(alias) = aliases.get(parent) {
                node["metadata"]["parentMessageId"] = json!(alias);
            }
        }
        // 另一设备仍在旧版本上续写，又成为首选端时，之前为该版本派生的 ID 应重新指回原节点。
        if let Some((base, suffix)) = key.rsplit_once('-') {
            if suffix.len() == 64 {
                if let Some(&position) = known.get(base) {
                    if conflict_id(base, &nodes[position])? == key {
                        aliases.insert(key.clone(), base.to_owned());
                        append = false;
                        continue;
                    }
                }
            }
        }
        if let Some(&position) = known.get(&key) {
            let old = &nodes[position];
            let conflict = old.pointer("/metadata/parentMessageId")
                != node.pointer("/metadata/parentMessageId")
                || (!partial(old) && !partial(&node) && content(old) != content(&node));
            if !conflict {
                if partial(old) && !partial(&node) {
                    nodes[position] = node;
                }
                append &= i == position && i < visible;
                continue;
            }
            // 同 ID 不同正文：稳定的派生 ID，重复拉取同一版本不再造分支；后继也沿新父节点走。
            let alias = conflict_id(&key, &node)?;
            aliases.insert(key, alias.clone());
            if known.contains_key(&alias) {
                append = false;
                continue;
            }
            node["id"] = json!(alias);
        }
        append &= i == visible + appended.len() && i < path_len;
        if append {
            appended.push(node);
            continue;
        }
        known.insert(id(&node)?.to_owned(), nodes.len());
        nodes.push(node);
    }
    let hidden = nodes.split_off(visible);
    nodes.extend(appended);
    if !hidden.is_empty() {
        a.metadata
            .insert("chatBranches".into(), Value::Array(hidden));
    }
    if let Some(saved) = b
        .metadata
        .get("mobileSavedMessageIds")
        .and_then(Value::as_array)
    {
        merge_saved_ids(&mut a.metadata, saved);
    }
    Some((
        serde_json::to_string(&nodes).ok()?,
        serde_json::to_string(&a.metadata).ok()?,
    ))
}

pub(crate) fn merge_saved_ids(metadata: &mut Metadata, saved: &[Value]) {
    let mut ids = metadata
        .get("mobileSavedMessageIds")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for key in saved {
        if key.is_string() && !ids.contains(key) {
            ids.push(key.clone());
        }
    }
    metadata.insert("mobileSavedMessageIds".into(), Value::Array(ids));
}
