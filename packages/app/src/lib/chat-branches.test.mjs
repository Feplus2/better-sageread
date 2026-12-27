import assert from "node:assert/strict";
import test from "node:test";
import { branchPositions, forkChatBranch, linkChatPath, readChatPath, selectChatBranch } from "./chat-branches.ts";

const message = (id, role = "assistant") => ({ id, role, parts: [{ type: "text", text: id }] });
const question = (id) => message(id, "user");
const original = { messages: [question("q"), message("a"), question("q2"), message("a2")] };
const ids = (path) => path.messages.map((item) => item.id);
const reopen = (path) =>
  readChatPath(structuredClone(linkChatPath(path.messages)), JSON.stringify({ chatBranches: path.inactiveMessages }));

test("历史回答从此处分支，后续提问各归其主，切换不循环", () => {
  const fork = forkChatBranch(original, "a", "copy");
  assert.deepEqual(ids(fork), ["q", "copy"]);
  assert.equal(fork.messages[1].parts[0].text, "a");
  assert.deepEqual(branchPositions(fork).get("copy"), { index: 1, count: 2 });
  assert.equal(selectChatBranch(fork, "copy", 1), null);
  fork.messages.push(question("other"), message("reply"));
  const back = selectChatBranch(reopen(fork), "copy", -1);
  assert.deepEqual(ids(back), ids(original));
  assert.equal(selectChatBranch(back, "a", -1), null);
  assert.deepEqual(ids(selectChatBranch(reopen(back), "a", 1)), ["q", "copy", "other", "reply"]);
  assert.deepEqual(ids(original), ["q", "a", "q2", "a2"]);
});

test("重生成和多级分支保留各自最后选中的路径，公共消息只存一份", () => {
  const inner = forkChatBranch(original, "a2", "new", message("new"));
  const outer = forkChatBranch(inner, "a", "outer", message("outer"));
  const third = forkChatBranch(outer, "outer", "third");
  const second = selectChatBranch(reopen(third), "third", -1);
  assert.deepEqual(ids(second), ["q", "outer"]);
  assert.deepEqual(branchPositions(second).get("outer"), { index: 1, count: 3 });
  const first = selectChatBranch(reopen(second), "outer", -1);
  assert.deepEqual(ids(first), ["q", "a", "q2", "new"]);
  assert.deepEqual(ids(selectChatBranch(first, "new", -1)), ids(original));
  assert.equal(first.inactiveMessages.length + first.messages.length, 7);
});

test("旧手机回答选择和真实上下文不一致时，不把另一版本的追问嫁接过来", () => {
  const path = readChatPath(
    original.messages,
    JSON.stringify({
      mobileSavedMessageIds: ["first"],
      mobileBranches: {
        q: { selected: 0, variants: [message("first"), message("a")] },
        q2: { selected: 1, variants: [message("a2"), message("alt2")] },
      },
    }),
  );
  assert.deepEqual(ids(path), ["q", "first"]);
  const last = selectChatBranch(reopen(path), "first", 1);
  assert.deepEqual(ids(last), ["q", "a", "q2", "alt2"]);
  assert.deepEqual(ids(selectChatBranch(last, "alt2", -1)), ids(original));
});

test("新旧客户端交替保存时保留两套分支，忽略损坏候选仍按原索引恢复选择", () => {
  const copy = forkChatBranch(original, "a", "0copy");
  const path = readChatPath(
    copy.messages,
    JSON.stringify({
      chatBranches: copy.inactiveMessages,
      mobileBranches: { q: { selected: 2, variants: [message("0copy"), null, message("phone")] } },
    }),
  );
  assert.deepEqual(ids(path), ["q", "phone"]);
  assert.equal(branchPositions(path).get("phone").count, 3);
  const previous = selectChatBranch(path, "phone", -1);
  assert.deepEqual(ids(previous), ["q", "0copy"]);
  assert.deepEqual(ids(selectChatBranch(previous, "0copy", -1)), ids(original));
});

test("并发追问按 ID 稳定排序，独立显示完整的问答对", () => {
  const phone = linkChatPath([...original.messages.slice(0, 2), question("q1"), message("a1")]);
  const desktop = linkChatPath(original.messages);
  const path = { messages: desktop, inactiveMessages: phone.slice(2) };
  assert.deepEqual(branchPositions(path).get("q2"), { index: 1, count: 2 });
  const selected = selectChatBranch(path, "q2", -1);
  assert.deepEqual(ids(selected), ["q", "a", "q1", "a1"]);
  assert.deepEqual(branchPositions(selected).get("q1"), { index: 0, count: 2 });
});

test("忽略失效入口和损坏的旧元数据，不允许从用户消息或重复 ID 建分支", () => {
  for (const metadata of ["invalid", "null", '{"mobileBranches":{"q":{"variants":[null,{}]}}}']) {
    const path = readChatPath(original.messages, metadata);
    assert.deepEqual(ids(path), ids(original));
    assert.equal(branchPositions(path).size, 0);
  }
  assert.equal(forkChatBranch(original, "missing", "new"), null);
  assert.equal(forkChatBranch(original, "q", "new"), null);
  assert.equal(forkChatBranch(original, "a", "q2"), null);
});
