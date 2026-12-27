import type { MessageMetadata } from "@/types/message";
import type { UIMessage } from "ai";

/** messages 始终是可直接交给 SDK / 导出的路径。其余节点只存一次，按最近离开的路径优先排列。 */
export interface ChatPath {
  messages: UIMessage[];
  inactiveMessages?: UIMessage[];
}

export interface BranchPosition {
  index: number;
  count: number;
}

interface LegacyBranch {
  variants: unknown[];
  selected: number;
}

export interface ChatBranchActions {
  positions: ReadonlyMap<string, BranchPosition>;
  fork: (messageId: string) => void;
  select: (messageId: string, direction: -1 | 1) => string | undefined;
}

const meta = (message: UIMessage) => message.metadata as MessageMetadata | undefined;
const order = (message: UIMessage) => meta(message)?.branchOrder ?? 0;

function link(message: UIMessage, parentMessageId: string | null, branchOrder = order(message)): UIMessage {
  if (meta(message)?.parentMessageId === parentMessageId && order(message) === branchOrder) return message;
  return { ...message, metadata: { ...meta(message), parentMessageId, branchOrder } };
}

/** 旧对话按原有顺序补齐父指针，根节点显式为 null。切勿对非活动节点按数组顺序补链。 */
export function linkChatPath(messages: UIMessage[]): UIMessage[] {
  return messages.map((message, index) => link(message, messages[index - 1]?.id ?? null));
}

function isMessage(value: unknown): value is UIMessage {
  const message = value as UIMessage | null;
  return (
    !!message &&
    typeof message.id === "string" &&
    !!message.id &&
    Array.isArray(message.parts) &&
    (message.role === "user" || message.role === "assistant" || message.role === "system")
  );
}

/** 磁盘兼容：早期手机把每个问题的多个回答存在 mobileBranches，切换不改实际上下文。
 * 已有追问只属于当时真正送给模型的回答。显示另一个版本时，把原回答及其后续一起收起。 */
export function readChatPath(messages: UIMessage[], metadata: string): ChatPath {
  let data: {
    chatBranches?: UIMessage[];
    mobileBranches?: Record<string, LegacyBranch>;
  } | null;
  try {
    data = JSON.parse(metadata);
  } catch {
    return { messages };
  }
  // 在新版存过分支后，旧手机还可能在同一行写入候选回答。两个字段共存时都要读取。
  const archived = Array.isArray(data?.chatBranches) ? data.chatBranches : undefined;
  const legacy = data?.mobileBranches;
  if (!archived && !legacy) return { messages };
  const seen = new Set(messages.map((message) => message.id));
  const inactiveMessages = archived?.filter((message) => {
    if (!isMessage(message) || seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
  if (!legacy || typeof legacy !== "object") return { messages, inactiveMessages };

  let path: ChatPath = { messages: linkChatPath(messages), inactiveMessages: inactiveMessages ?? [] };
  const archivedByParent = groupInactive(path);
  // 从后向前导入，外层分叉收起时也能保留内层的选择。
  for (let i = messages.length - 1; i >= 0; i--) {
    const answer = path.messages[i];
    if (answer.role !== "assistant") continue;
    const parentId = messages[i - 1]?.id ?? null;
    const record: LegacyBranch | undefined = legacy[parentId ?? answer.id];
    if (!Array.isArray(record?.variants)) continue;
    let selected: UIMessage | undefined;
    const peers = archivedByParent.get(parentId);
    let maxOrder = peers?.reduce((max, node) => Math.max(max, order(node)), order(answer));
    let activeOrder = peers ? order(answer) : record.variants.length;
    for (const [index, variant] of record.variants.entries()) {
      if (!isMessage(variant) || variant.role !== "assistant") continue;
      if (variant.id === answer.id) {
        if (!peers) activeOrder = index;
      } else if (!seen.has(variant.id)) {
        seen.add(variant.id);
        const linked = link(variant, parentId, maxOrder === undefined ? index : ++maxOrder);
        path.inactiveMessages?.push(linked);
        if (record.selected === index) selected = linked;
      }
    }
    path.messages[i] = link(answer, parentId, activeOrder);
    if (selected) path = switchTo(path, i, selected);
  }
  return path;
}

/** 同一父节点下按创建次序展示。两端离线同时分叉时，以 ID 打破平局，和本机选过哪条无关。 */
function compareSiblings(a: UIMessage, b: UIMessage) {
  return order(a) - order(b) || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
}

function groupInactive(path: ChatPath) {
  const groups = new Map<string | null, UIMessage[]>();
  for (const message of path.inactiveMessages ?? []) {
    const parent = meta(message)?.parentMessageId;
    if (parent === undefined) continue;
    const group = groups.get(parent) ?? [];
    group.push(message);
    groups.set(parent, group);
  }
  return groups;
}

export function branchPositions(path: ChatPath): Map<string, BranchPosition> {
  const positions = new Map<string, BranchPosition>();
  if (!path.inactiveMessages?.length) return positions;
  const groups = groupInactive(path);
  for (const [i, message] of path.messages.entries()) {
    const siblings = groups.get(path.messages[i - 1]?.id ?? null);
    if (!siblings?.length) continue;
    const index = siblings.filter((other) => compareSiblings(other, message) < 0).length;
    positions.set(message.id, { index, count: siblings.length + 1 });
  }
  return positions;
}

function switchTo(path: ChatPath, index: number, target: UIMessage): ChatPath {
  const groups = groupInactive(path);
  const messages = path.messages.slice(0, index);
  const visible = new Set(messages.map((message) => message.id));
  let next: UIMessage | undefined = target;
  while (next && !visible.has(next.id)) {
    messages.push(next);
    visible.add(next.id);
    next = groups.get(next.id)?.[0];
  }
  return {
    messages,
    inactiveMessages: [
      ...linkChatPath(path.messages).slice(index),
      ...(path.inactiveMessages ?? []).filter((message) => !visible.has(message.id)),
    ],
  };
}

export function selectChatBranch(path: ChatPath, messageId: string, direction: -1 | 1): ChatPath | null {
  const index = path.messages.findIndex((message) => message.id === messageId);
  if (index < 0) return null;
  const siblings = groupInactive(path).get(path.messages[index - 1]?.id ?? null);
  if (!siblings?.length) return null;
  const choices = [path.messages[index], ...siblings].sort(compareSiblings);
  const target = choices[choices.indexOf(path.messages[index]) + direction];
  return target ? switchTo(path, index, target) : null;
}

/** 同步时保持正在阅读的分支，沿该分支接续另一端的新增消息。重新打开对话才默认用磁盘选中的路径。 */
export function keepOpenBranch(open: UIMessage[], synced: ChatPath): ChatPath {
  const divergence = open.findIndex((message, i) => message.id !== synced.messages[i]?.id);
  if (divergence < 0 || !synced.inactiveMessages?.length) return synced;
  const target = synced.inactiveMessages.find((node) => node.id === open[divergence].id);
  if (!target) return synced;
  // 同步前正在浏览的路径可能也有内层分支。恢复时应优先跟随用户原先所在的子节点。
  const preferred = new Set(open.slice(divergence).map((node) => node.id));
  const inactiveMessages = [
    ...synced.inactiveMessages.filter((node) => preferred.has(node.id)),
    ...synced.inactiveMessages.filter((node) => !preferred.has(node.id)),
  ];
  return switchTo({ ...synced, inactiveMessages }, divergence, target);
}

/** 显式分支复用该回答，可直接追问。重新生成则用 SDK 产出的新回答，两者都不复制公共前缀。 */
export function forkChatBranch(
  path: ChatPath,
  messageId: string,
  newId: string,
  generated?: UIMessage,
): ChatPath | null {
  const index = path.messages.findIndex((message) => message.id === messageId && message.role === "assistant");
  if (index < 0 || !newId || (generated && generated.role !== "assistant")) return null;
  if (path.messages.some((item) => item.id === newId) || path.inactiveMessages?.some((item) => item.id === newId))
    return null;
  const original = path.messages[index];
  const parentId = path.messages[index - 1]?.id ?? null;
  const siblings = groupInactive(path).get(parentId) ?? [];
  const nextOrder = siblings.reduce((max, sibling) => Math.max(max, order(sibling)), order(original)) + 1;
  const target = link({ ...(generated ?? original), id: newId }, parentId, nextOrder);
  return switchTo(path, index, target);
}
