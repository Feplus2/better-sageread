import { linkChatPath, readChatPath } from "@/lib/chat-branches";
import type { RawThread, Thread, ThreadScope, ThreadSummary } from "@/types/thread";
import { invoke } from "@tauri-apps/api/core";
import type { UIMessage } from "ai";

export interface ThreadMetadata {
  semanticContext?: string;
  [key: string]: any;
}

function decodeThread(raw: RawThread): Thread {
  return { ...raw, ...readChatPath(JSON.parse(raw.messages), raw.metadata) };
}

// 同一会话的提交、完成、切换、摘要和改名串行写。重开会话等到已提交的修改落盘。
const edits = new Map<string, Promise<Thread>>();

export async function createThread(
  bookId: string | undefined,
  title: string,
  initialMessages: UIMessage[],
  scope: ThreadScope = "book",
): Promise<Thread> {
  try {
    const payload = {
      book_id: bookId,
      title,
      metadata: JSON.stringify({}),
      messages_json: JSON.stringify(linkChatPath(initialMessages)),
      scope,
    };

    const newThread: RawThread = await invoke("create_thread", { payload });

    return decodeThread(newThread);
  } catch (error) {
    console.error("Error creating thread:", error);
    throw new Error("Failed to create thread on the backend.");
  }
}

export interface EditThreadOptions {
  title?: string;
  metadata?: Record<string, any>;
  /** 只修改指定顶层键（null 移除），避免摘要、保存笔记和分支并发回写过期的整份 metadata。 */
  metadataPatch?: Record<string, unknown>;
  baseUpdatedAt?: number;
  messages?: UIMessage[];
  starred?: boolean;
}

export async function editThread(threadId: string, options: EditThreadOptions): Promise<Thread> {
  const previous = edits.get(threadId);
  const write = async () => {
    const payload = {
      id: threadId,
      title: options.title,
      metadata: options.metadata ? JSON.stringify(options.metadata) : undefined,
      metadata_patch: options.metadataPatch,
      base_updated_at: options.baseUpdatedAt,
      messages_json: options.messages ? JSON.stringify(linkChatPath(options.messages)) : undefined,
      starred: options.starred,
    };
    return decodeThread(await invoke<RawThread>("edit_thread", { payload }));
  };
  const pending = previous ? previous.then(write, write) : write();
  edits.set(threadId, pending);
  try {
    return await pending;
  } catch (error) {
    console.error("Error editing thread:", error);
    throw new Error("Failed to edit thread on the backend.");
  } finally {
    if (edits.get(threadId) === pending) edits.delete(threadId);
  }
}

export async function getLatestThreadBybookId(bookId: string | undefined, scope: ThreadScope): Promise<Thread | null> {
  try {
    if (edits.size) await Promise.allSettled(edits.values());
    const result: RawThread | null = await invoke("get_latest_thread_by_book_id", { bookId, scope });
    return result ? decodeThread(result) : null;
  } catch (error) {
    console.error("Error getting latest thread by book key:", error);
    throw new Error("Failed to get latest thread from the backend.");
  }
}

export async function getThreadsBybookId(bookId: string | null): Promise<ThreadSummary[]> {
  try {
    const result: ThreadSummary[] = await invoke("get_threads_by_book_id", { bookId: bookId });
    return result;
  } catch (error) {
    console.error("Error getting threads by book key:", error);
    throw new Error("Failed to get threads from the backend.");
  }
}

export async function getAllThreads(): Promise<ThreadSummary[]> {
  try {
    const result: ThreadSummary[] = await invoke("get_all_threads");
    return result;
  } catch (error) {
    console.error("Error getting all threads:", error);
    throw new Error("Failed to get all threads from the backend.");
  }
}

export async function getGlobalThreads(): Promise<ThreadSummary[]> {
  try {
    const result: ThreadSummary[] = await invoke("get_global_threads");
    return result;
  } catch (error) {
    console.error("Error getting global threads:", error);
    throw new Error("Failed to get global threads from the backend.");
  }
}

export async function getThreadById(threadId: string): Promise<Thread> {
  try {
    const pending = edits.get(threadId);
    if (pending) await Promise.allSettled([pending]);
    const result: RawThread = await invoke("get_thread_by_id", { threadId });
    return decodeThread(result);
  } catch (error) {
    console.error("Error getting thread by id:", error);
    throw new Error("Failed to get thread from the backend.");
  }
}

export async function deleteThread(threadId: string): Promise<void> {
  try {
    await invoke("delete_thread", { threadId });
  } catch (error) {
    console.error("Error deleting thread:", error);
    throw new Error("Failed to delete thread from the backend.");
  }
}
