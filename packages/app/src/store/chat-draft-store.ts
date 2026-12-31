import { create } from "zustand";

export interface DraftChatReference {
  id: string;
  text: string;
  markerNum?: number;
}

/** 聊天输入草稿与已攒引用（M3-d 裁定：抽屉收起不清未发送内容，重拉原样复原）。
 *  按 `${agentScope}:${bookId}` 分键；不持久化到磁盘（会话级草稿），但活在整个运行期。
 *  移动端多段引用累积也依赖此表在面板关闭后不丢失已攒引用。 */
interface ChatDraftState {
  drafts: Record<string, string>;
  referencesByKey: Record<string, DraftChatReference[]>;
  markerSeqByKey: Record<string, number>;
  setDraft: (key: string, value: string | ((prev: string) => string)) => void;
  setReferences: (
    key: string,
    value: DraftChatReference[] | ((prev: DraftChatReference[]) => DraftChatReference[]),
  ) => void;
  nextMarkerNum: (key: string) => number;
  addReferenceWithDraft: (
    key: string,
    text: string,
  ) => { ref: DraftChatReference; markerNum: number; added: boolean } | null;
}

export const useChatDraftStore = create<ChatDraftState>()((set, get) => ({
  drafts: {},
  referencesByKey: {},
  markerSeqByKey: {},
  setDraft: (key, value) => {
    const prev = get().drafts[key] ?? "";
    const next = typeof value === "function" ? value(prev) : value;
    set((s) => ({ drafts: { ...s.drafts, [key]: next } }));
  },
  setReferences: (key, value) => {
    const prev = get().referencesByKey[key] ?? [];
    const next = typeof value === "function" ? value(prev) : value;
    set((s) => ({ referencesByKey: { ...s.referencesByKey, [key]: next } }));
  },
  nextMarkerNum: (key) => {
    const next = (get().markerSeqByKey[key] ?? 0) + 1;
    set((s) => ({ markerSeqByKey: { ...s.markerSeqByKey, [key]: next } }));
    return next;
  },
  addReferenceWithDraft: (key, rawText) => {
    const trimmed = rawText.trim();
    if (!trimmed) return null;
    const prevRefs = get().referencesByKey[key] ?? [];
    const existing = prevRefs.find((item) => item.text === trimmed);
    if (existing) {
      const markerNum = existing.markerNum ?? 1;
      return { ref: existing, markerNum, added: false };
    }
    const markerNum = get().nextMarkerNum(key);
    const ref: DraftChatReference = {
      id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: trimmed,
      markerNum,
    };
    const token = `⟦引用${markerNum}⟧ `;
    set((s) => {
      const prevDraft = s.drafts[key] ?? "";
      const nextDraft = prevDraft ? (/\s$/.test(prevDraft) ? `${prevDraft}${token}` : `${prevDraft} ${token}`) : token;
      return {
        referencesByKey: { ...s.referencesByKey, [key]: [...(s.referencesByKey[key] ?? []), ref] },
        drafts: { ...s.drafts, [key]: nextDraft },
      };
    });
    return { ref, markerNum, added: true };
  },
}));
