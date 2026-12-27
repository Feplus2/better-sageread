# 04 · Agent 系统

> AI 助手三件套：**全局助手（central）/ 阅读助手（reader）/ 论文助手（paper）**。前端实现在 `packages/app/src/ai/`，Rust 侧支撑在 `src-tauri/src/core/{agent_ws,skills,mcp,local_api,secrets,prompts}/`。设计文档（`docs/agent-*.md`）记录演进史，本章以代码为准；不一致点汇总在第 8 节。

## 1. 三个 scope 与工具注册表

- 角色类型 `AgentScope = "central" | "reader" | "paper"` 定义在 `ai/tools/registry.ts:75`；工具归属维度 `ToolScope = "central" | "reader" | "shared" | "mcp"` 在 :66（注意：`"reader"` 是合法 ToolScope 但**没有任何工具静态注册到它**——reader 的专属工具全是工厂函数动态创建）
- 静态注册表是模块级数组 `registry`（:92），组装入口 `getToolsForScope(agentScope, context)`（:342）；提示词里的工具策略**不走生成器**——2026-09 分层重构后，三个 scope 的工具使用策略集中在各自的系统策略段（`constants/prompt.ts` 的 `buildReaderPolicy`、`paper-prompt.ts` 的 `PAPER_POLICY_*`、`central-prompt.ts` 的 `CENTRAL_POLICY`）加三 scope 共享的 `constants/shared-policy.ts`，工具的参数级说明走各工具 schema 的 describe；`getToolDescriptions()`（:415）只是注册表描述的文本汇总，**当前无调用方**

**各 scope 实际挂载**

- **shared（三 scope 通用）**：notes、getBooks、getReadingStats、getSkills、mindmap、webSearch、sciverseSearch、文件五件套（readLocalFile/writeFile/editFile/searchFiles/runCommand）、exportNotes、askAppHelp、readImage、viewImages。共享能力不随 New/Legacy 文档模式裁剪；viewImages 一次 1–6 张。
- **readThread（条件注入，三 scope）**：召回当前（或指定）对话的完整问答（仅用户/AI 消息，工具/思考跳过）。`context.threadId` 存在时注入（新对话首条消息时无线程不注入）——上下文活塞截断后，Agent 整理对话笔记或回顾早期内容前必用；用法与口径见 `ai/tools/read-thread.ts` 头注。
- **central 专属管理工具**：manageBook、convertPdf、importBook、importPaper、manageSync、searchDevDocs、vectorizeBook、manageTags、trashManager、managePreferences、switchModel、manageThreads、importFont、httpRequest、downloadFile、extractZip、manageSkill、manageSecrets、manageMcp、managePaperFolders、processPaper、translateBook、manageNotes。New/Legacy 还都有论文 `getFigures/getCitations`，必须显式传 `doc=paper:<id>`，缺 doc 或 book doc 会报错。
- **reader（需 bookId 闭包）**：New——readDocument/getDocumentInfo/searchLibrary（受 retrievalScope 约束）、getReadingPosition、manageNotes；Legacy——ragSearch/ragToc/ragContext/ragRange（向量能力门控）、readBookSection、readAtReadingPosition。图片走 readImage/viewImages；书籍不注册独立 getFigures/getCitations。
- **paper（需 paperId）**：New——getDocumentInfo/readDocument/searchLibrary/getCitationGraph/getFigures/getCitations/getReadingPosition + manageNotes；Legacy——getPaperToc/readPaperSection/readPaperFull/getPaperInfo/getFigures/getCitations + paperSearch/paperContext（向量门控）。paper extras 省略 doc 时读取绑定论文，显式 doc 仍受范围门禁。
- **MCP 工具不在静态组装里**，由 transport 在发请求时合并。
- **两个用户可见设置**：① 文档工具模式仅 `new`（默认）/ `legacy`（回退），旧 Both/非法持久化值与 override 归一为 `new`，显式 Legacy 保留；② 检索范围 reader=本书/图书馆/图书馆+论文库，paper=本篇/论文库/论文库+图书馆，按书/论文持久化。缺失 key 才回退 reader=`current`、paper=`library`，central 恒 `all`；不改写已保存范围。提示词与工具面按实际模式生成，改工具时同步三个 `*-prompt` 策略段。
- **searchLibrary 检索与续扫**：topK 最多 30，支持权重与 includeReferences；命中带可重放 read/anchor_precision。未索引标题/关键词通道独立于向量配置，library/all 正文扫描有界并报告 partial/truncated；有 next_cursor 时以相同 query/参数续扫后续文档，游标绑定查询并避免跨页重复，current/doc 不使用 cursor。

命名约定：MCP 工具键为 `mcp_{sanitize(server名)}_{toolName}`（`ai/mcp/mcp-manager.ts:44-46,183-189`），description 前加 `[server名]`；工具文件按目录分组 `ai/tools/central/`、`ai/tools/paper/`、根级共享文件，各目录有 barrel（`index.ts`）。新工具的开发套路见 `docs/agent-tool-recipe.md`（步骤清单也浓缩在 `06-dev-workflow.md` 第 9 节）。

两个维护要点：

- 增删工具时真正的同步点是**提示词系统策略段**（`prompt.ts` 的 `buildReaderPolicy` / `paper-prompt.ts` 的 `PAPER_POLICY_*` / `central-prompt.ts` 的 `CENTRAL_POLICY`，共享规则在 `shared-policy.ts`）与各工具 schema 的 describe——漏改策略段则模型不知道新工具的存在与分工；风格层（`agent-styles.ts`）不含任何工具内容，无需同步；`getToolDescriptions()` 里也手动同步了一份 paper 工厂工具描述（`registry.ts:424-445`），但该函数无调用方，改它不影响模型所见
- reader/paper 的专属工具是**工厂函数**（闭包捕获 bookId/paperId），不是静态注册——所以 `ToolScope` 里的 `"reader"` 分支恒为空，排查"工具没挂"先看组装时的 context 是否传了 id

## 2. 安全三档、canonical 路径与确认卡

- `AgentSafetyMode = "strict" | "relaxed" | "full"`，默认 `strict`。常规文件/图片/命令语义：
  - `strict` — 界外读、界外写与命令执行先确认；界内普通读/写静默。
  - `relaxed` — 界外读免确认；界外写与命令仍确认。
  - `full` — 常规界外读写与命令静默，审计照写；下列恒确认/拒绝例外仍生效。
  - httpRequest 非 GET 或携带密钥引用、manageSecrets set/delete、破坏性删除/恢复等按 guard 矩阵恒确认；敏感图片路径、目录和超过 20MiB 的图片在所有模式都拒绝。
- 分档集中在 `ai/utils/tool-guard.ts`：writeFile/editFile→fileWrite，readLocalFile/searchFiles→fileRead，readImage/viewImages→imageRead，runCommand→command，httpRequest→network；远程 MCP、manageMcp/manageNotes/manageSkill/manageThreads/importPaper/processPaper 等特殊分支也在同一守卫中。
- 内部授权不进模型 schema：`allowOutside/rootOverride/imageRoots/imageGrant/imageGrants/expectedResolved` 由 guard 注入并覆盖模型同名字段。界内/界外预检走 Rust `agent_resolve_path`，不使用 TS 词法根前缀。
- 本地图片由 `agent_read_image` 在同一 Rust 调用中完成 canonical 判界、敏感路径/目录/20MiB 检查、授权复核与字节读取。授权绑定原始 path 和 `expectedResolved`；strict 在读取字节前确认，relaxed/full 免确认但仍需授权。junction retarget 或换原始 path 会失败。viewImages 与 guard 共用 `collectImageTargets`，混合批次一张确认卡、逐路径 grants；attachment:// 不走本地判界。
- 确认卡 UI 为 `components/side-chat/agent-confirm-card.tsx`，确认桥为 `store/agent-confirm-store.ts` 队列；全局、阅读、论文三个聊天面板均挂载。会话免打扰只适用于 guard 允许记忆的同类请求，不覆盖恒确认例外。

## 3. 滚动摘要压缩（上下文活塞）

- **存储**：`threads` 表 `metadata` 列（JSON），键 `conversationSummary = {text, coveredCount, lastCoveredMessageId, updatedAt}`（`services/conversation-summary-service.ts:12-24`）
- **按模型窗口计算双水位**：`ai/providers/context-window.ts` 的 `resolveContextBudget` 使用模型列表 `contextWindow/maxOutputTokens`，其次家族表，未知模型默认 1M；高低水位满足 `0 < lowWater <= highWater <= floor(W*0.8)`，显式小窗口也不会套用旧的 256k/128k 固定值。最近消息保底 10 条，token 估算仍是 CJK≈1 token/字、其余≈1/4 字符。
- **不动原始 messages**：压缩只把 dropped 前缀增量滚成摘要写回 `thread.metadata`，`messages` 列不改；摘要注入保留段第一条 user 消息前缀，不再拼进 system prompt，system 与最近对话保持逐字节稳定。
- 压缩用辅助模型 `generateText`（:148-158）；对齐校验（coveredCount/lastCoveredMessageId 对不上则从头重滚）在 :129-136；失败降级沿用旧摘要、不阻断聊天
- 旧机制残留：`selectValidMessages`（8 条硬截断）仍在 `message-selector.ts:14-49`，但已是死代码

## 4. 技能系统

- **存储**：`skills` 表（`schema.sql:134-142`）：name UNIQUE、content（Markdown SOP）、is_active、is_system（系统技能不可删）；`scope` 列由迁移添加（`database.rs:119-131`，默认 `'both'`）
- **`default-skills.json` 是种子而非数据源**：`database.rs` 在库初始化时把内嵌 JSON 插入 skills 表；存量库不自动更新。2026-09 提示词分层重构后，种子只剩"生成思维导图"一条；原来的"系统提示词"条目（reader 基词，is_system=true）已退役——**三个 scope 的内置基词全部代码化**（风格层 `constants/agent-styles.ts`，系统策略层各 `*-prompt.ts` + `shared-policy.ts`），随安装包版本化，不再依赖 DB 迁移手术（`database.rs` 里 v2→v2.6 的手术链仅作历史保留，已恒为空操作）。存量库里的旧系统技能行不再被读取；若其内容非任何一代官方文案（真·用户自定义），`prompt-preset-service.ts` 的 `migrateLegacyReaderBaseIfNeeded()` 会把它保全为未激活的 reader 预设（幂等，每会话最多一次）
- **SKILL.md 兼容导入（Claude Code skills 生态）**：解析器 `services/skill-import-service.ts`——YAML frontmatter 取 `name`（必填）/`description`/`scope`（缺省全选三 scope，:21-28），body 作 content 落库（:113-121，恒 `isSystem:false`）。三通道：SKILL.md 直链 URL、GitHub 仓库/目录 URL（转 raw.githubusercontent.com，main 失败试 master，:77-147）、粘贴文本。UI 入口 `pages/skills/components/skill-import-dialog.tsx`，导入后扫 `{{secret:NAME}}` 占位并引导去密钥保管箱补齐（:38-49）。**不自建技能市场**（拍板不做）
- Agent 侧工具：`getSkills`（shared）、`manageSkill`（central）
- **勿混淆**：`core/prompts/`（`prompt_presets` 表）是 reader/paper 的**命名提示词预设**（同 scope 内 `is_active` 互斥，无激活行=用内置默认，`database.rs:243-259`、`prompts/models.rs:7-19`），与技能是两套东西

## 5. MCP 接入

**双传输**

- 远程：自研 `StreamableHttpMcpTransport` 与 `SseLegacyMcpTransport`（`ai/mcp/mcp-transport.ts`）；连接管理器 `ai/mcp/mcp-manager.ts`（`getMcpToolsForScope` :154-210；10s 超时、失败降级进 failures 不阻塞本条消息；生命周期跟随单次请求）。B1 结论写在模块头（:5-13）：`experimental_createMCPClient` 直接从 `ai` 包导出，**无需 `@ai-sdk/mcp`**；统一走 @tauri-apps/plugin-http 绕 CORS
- stdio：Rust 子进程桥 `core/mcp/mod.rs`（命令 `mcp_stdio_start/write/close`，stdout 逐行 emit `mcp-stdio://{session_id}`，stderr 进审计日志且脱敏；Windows `cmd /C` 包裹 + CREATE_NO_WINDOW + Job Object 防孤儿 + taskkill 树杀，:1-11,89-97）；前端 `ai/mcp/tauri-stdio-transport.ts`；首次启动有确认卡 `confirmStdioLaunch`（`mcp-manager.ts:100-113`，strict/relaxed 确认、full 静默）

**配置模型**：`store/mcp-store.ts:7-25`（`McpServer`：transport stdio/http/sse、command/args/env、url/headers、scope 数组、enabled、source/registryName），persist version 2 迁移在 :69-90（v1 scope 单值→集合）。

**市场一键安装**：数据源官方 Registry `https://registry.modelcontextprotocol.io/v0/servers`（`services/mcp-registry-service.ts:14,87-123`，tauriFetch 绕 CORS，按 official+isLatest 去重）；映射 `buildInstallPrefill`（:172-234）：streamable-http→http+url、npm→stdio+npx、pypi→uvx、oci 标不支持；`isSecret` 的 env 预填 `{{secret:NAME}}`。UI `pages/skills/tabs/mcp-market-dialog.tsx`（安装=预填回表单，用户确认后落 mcp-store）。注意 Registry 字段实测为 camelCase（`registryType`/`environmentVariables`/`isSecret`），仅顶层 `environment_variables` 保留 snake（`mcp-registry-service.ts:7-10,62`）——与 ecosystem-plan 文档口径不同。

**密钥迁移**：存量明文迁移器 `core/secrets/migrate.rs`（启动时跑，`lib.rs:164-165`；幂等标记 `"secretsMigratedTo":"keyring"`，set 成功才置空字段，失败可重入不阻塞启动）。运行时替换：stdio env 在 Rust spawn 前 `resolve_secret_refs`；http/sse headers 在前端经 `secret_resolve_batch` 批量替换（`mcp-manager.ts:86-96`）。

**Agent 自管理**：`manageMcp` 工具（`ai/tools/central/manage-mcp.ts`，list/create/update/toggle/delete 写 mcp-store，central 专属；门控见第 2 节）。

## 6. 本地 API 通道（I2）

模块 `core/local_api/mod.rs`，命令 `start_local_api`（:298-325），由前端启动时调用（`src/main.tsx:26`）。"I2" 是它在路线图里的批次代号，代码里没有这个名字。

- 形态：手搓 HTTP（无框架），绑定 `127.0.0.1:0` **随机端口**，启动生成 UUID token，`{port, token}` 写入 `{appData}/mcp-local.json`（Unix 0600，:277-310）
- 端点仅两个：`GET /health` 免 token 存活探测（:182-185）；`POST /embed` 凭 `Authorization: Bearer {token}`（:188-206），用当前选中向量模型 + keyring 密钥做嵌入，只回向量/model/dimension（:208-244）
- 密钥由 `secrets::get_secret(app, "vector-model", {modelId})` 取（:125），**MCP 进程全程不见 key**
- 用途：供外部 MCP 进程（sageread-mcp，被 Claude Desktop 等拉起）把执行类调用转发给运行中的 app——语义检索的嵌入在 app 侧执行，sqlite-vec 近邻仍在 MCP 进程（只读库）
- 审计：`{appData}/agent-audit/local-api.jsonl`（auth-fail 与 embed 记录，写盘前 `redact_secrets` 脱敏，:195-274）

## 7. chat transport 接线

`ai/custom-chat-transport.ts` 实现 AI SDK v7 的 `ChatTransport<UIMessage>`（:63，v7 起 `system` 更名 `instructions`），核心 `sendMessages`（:85-270）：

1. `prepareSendMessagesRequest` 把 `chatContext`（agentScope/activeBookId/paperScopeIds/threadId）塞进 body；body 缺失时按 scopeHint 读活注册表兜底（`utils/live-chat-context.ts`）
2. 多模态闸：非视觉模型 `stripFileParts` + mediaType 魔数嗅探修复（:122-151）
3. 引用块拼装（`processQuoteMessages`）+ 图片附件物化（仅最后一条 user 消息带真图，更早轮次降级 ⟦可用 readImage 重看⟧ 存根）
4. 上下文活塞按 `resolveContextBudget` 的模型窗口高低水位选择消息 + 老轮次 RAG 结果存根降级；被裁前缀滚成摘要（第 3 节）。
5. 工具组装：`getToolsForScope(scope, ctx)` 合并 `await getMcpToolsForScope(scope)`（MCP 失败逐个 toast），再过 `wrapToolsWithGuard` 安全门控。
6. **D8 目录牌**（`tools/lazy-toolset.ts`）：工具池 >30 个或 schema >12k 字符时，请求工具面收缩为 describeTool/useTool 两个入口 + 目录牌文本进 system 静态区；Zod 工具在 useTool 转发前校验并填默认值，裸 JSON Schema MCP 工具跳过不兼容的本地 asSchema 校验。
7. 请求历史先 `sanitizeMessageParts`、sanitize 旧 raw MCP 图片，再以 `adaptToolHistoryForRequest` 适配 direct↔directory；随后 `await convertToModelMessages(..., { tools: conversionTools, ignoreIncompleteToolCalls: true })`。未知/已下线工具结果与元数据保留，conversion-only stub 不进入 live 工具面，UI/DB 原消息不改。
8. system prompt = buildPrompt + 目录牌 + 工作区段 + memory.md 段 + 动态状态段；前情摘要单独注入保留段第一条 user 消息前缀，不进入 system prompt。
9. `streamText({ toolChoice:"auto", stopWhen: isStepCount(20), tools, instructions, ... })` 的 ReAct 循环，`onEnd` 关闭 MCP 连接；`toUIMessageStream` 回流给 useChat

思考强度经 `chatReasoningProviderOptions` 下发（:226-229）；**UI 刷新节流 `experimental_throttle: 150ms`**（`hooks/use-chat-state.ts:207`——2026-09-08 长推理流卡死根修：50ms 下每 tick 整页重渲染，思考型模型高频长流时事件循环积压致死；CDP 强制长流 A/B 实证）；`reconnectToStream` 返回 null（不支持断流重连）。

## 8. 系统提示词组装与 Agent 工作区

**提示词组装**（每条消息发送时重新组装）：

- `constants/prompt.ts:15-24` 按 `agentScope` 路由到三个构建器。2026-09 分层重构后，每个构建器的产出都是同一个三层结构：**风格层**（激活预设 ?? `agent-styles.ts` 的内置默认风格；全局助手暂无预设恒用默认）+ **通用规范**（`shared-policy.ts`）+ **系统策略段**（`prompt.ts` 的 `buildReaderPolicy` / `paper-prompt.ts` 的 `PAPER_POLICY_*` / `central-prompt.ts` 的 `CENTRAL_POLICY`，检索能力按 `hasVectorCapability()` 分档拼接）；之后照旧叠加激活技能清单与书籍/论文元数据。预设只替换风格层，够不到策略段
- transport 的 system 拼装顺序：buildPrompt + 目录牌（D8，条件触发）+ 工作区段 + memory.md 段 + 动态状态段（阅读位置、当前时间）；前情摘要不在这里，而是注入保留段第一条 user 消息前缀。
- 书籍【当前阅读图书元信息与目录】的目录段：优先用 EPUB 原生 TOC 整段替换（`ChatContext.bookTocMd` 由阅读面板从 foliate `bookDoc.toc` 构建下发，`prompt.ts` 的 `replaceTocSection`）——metadata.md 的目录由转换器生成、段号曾被 markdown 转义吃掉（"5.6"→"5.\."，转换器侧待修见 `docs/plans/books-converter-optimizations.md` 第 2 条）
- **提示词预设**（`prompt_presets` 表）：reader/paper 的命名风格预设，同 scope 内 `is_active` 互斥，无激活行时用内置默认风格（`database.rs:243-259`、`core/prompts/models.rs:7-19`）；与技能是两套东西，别混淆

**Agent 工作区**：默认根 `{appData}/agent-workspace/`（`core/agent_ws/mod.rs:7-16`），其中的 `memory.md` 由 Agent 通过文件五件套（readLocalFile/writeFile/editFile/searchFiles/runCommand）自管理，作为跨会话记忆注入 system prompt（注入点在 `custom-chat-transport.ts:164-169` 的拼装段）。界内/界外判定统一走 Rust `agent_resolve_path`（canonicalize + 根前缀，`agent_ws/commands.rs:69-77`）——**路径守卫只有这一处实现**，前端守卫只是它的调用方；同文件 :9-14 还定义了读取限额常量（防 Agent 一次读爆上下文）。

**提示词预设的 UI**：AI Hub 第二个 tab（`pages/skills/index.tsx:9-14`）；预设与技能的区别——预设是"风格层的命名替换"（同 scope 互斥激活，只影响角色/语气/表达偏好，工具策略由系统内置、预设够不到），技能是"可叠加的 SOP 片段"（多条同时激活）。

## 9. 模型层、快捷指令与审计

**模型层**（`ai/providers/factory.ts`）：

- 支持的 provider：openai / anthropic / google(gemini) / deepseek / grok / openrouter / kimi / zhipu / minimax / xiaomi / qwen / doubao / ollama / lmstudio + 自定义（预置 14 家，`constants/predefined-providers.ts`；每家预填多协议端点，见 `docs/plans/provider-endpoint-matrix.md`）。**fetch 走向（2026-10-22 改）**：所有 provider（含原生 OpenAI Responses/Anthropic/Gemini）统一传 `fetch: fetchTauri`，走 Rust 网络栈绕 CORS——webview 默认 fetch 对 Kimi 等厂商会直接 `Failed to fetch`；只有 OpenRouter 专用 adapter 与 MCP 另有自己的传输
- 思考强度：`reasoning-map.ts` 按端点/模型分档生成请求体补丁（`chatReasoningBodyPatch`），聊天模型按用户档位动态下发；摘要压缩、术语表抽取等轻量任务走辅助模型实例（`createUtilityModelInstance`）并尽量关闭思考
- 密钥运行时加载：前端仅经 `secret_get_for_runtime` 把 key 载入内存发请求，zustand `partialize` 保证不落盘（`services/secret-init.ts:16`）

**快捷指令**（quick-command-store）：AI Hub 第一个 tab（`pages/skills/index.tsx:9-14`），用户自定义的常用提示词片段，聊天输入处一键插入。

**模型选择 UI**：`components/side-chat/model-selector.tsx`（三个助手入口共用）；central 的 `switchModel` 工具让 Agent 自己换模型（`registry.ts` central 专属区）。技能的 `is_active` 控制是否叠加进提示词（`constants/prompt.ts:13-26` 只取激活项），未激活的技能对模型不可见。

**单条消息的工具往返上限**：`stopWhen: stepCountIs(20)`（`custom-chat-transport.ts:176-188`）——一次发送最多 20 步 ReAct 循环；`reconnectToStream` 恒 null（:214-220），刷新页面后流式即终止、不支持断流重连。

**审计日志**：`{appData}/agent-audit/*.jsonl`（如 `mcp-stdio.jsonl`、`local-api.jsonl`、`tool-catalog.jsonl`）。所有写盘日志先过 `redact_secrets` 脱敏（`core/secrets/mod.rs:244-279`），脱敏模式清单与前端 `ai/utils/secret-patterns.ts` 保持一致。`full` 档静默放行写操作时也照写审计。`tool-catalog.jsonl` 是目录牌模式观测（P4-4）：describeTool/useTool 调用序列（时间戳+进程内单调 seq+工具名+参数键名，参数值绝不进日志），供复盘「查牌→执行」链路。

### 桌面端的联网工具与回答配图

在「设置 → 模型提供商 → DeepSeek」或「设置 → 网络搜索 → DeepSeek 联网服务」任选一处填写官方 API Key。官方对话模型、搜索（含搜图）和网页抓取可共用这把 Key。两处都填写时各用各的，清空其中一处会恢复复用。自定义中转地址不参与复用。原先手动关闭联网服务的用户须重新打开开关。

- **模型调用**在设置中选择官方 DeepSeek 后，刷新型号列表、对话和辅助模型都能使用共享 Key。若转换、翻译所用的 Chat 端点与选定的官方模型地址不匹配，应用会提示检查端点。
- **普通搜索**沿用聊天框选定的引擎。要将 DeepSeek 用作普通网页搜索，可在联网服务卡片上设为网页搜索引擎，也可用聊天框的搜索菜单切换。其他引擎仍可选。
- **读取链接**时，助手可对用户给出的公开网址调用 `webFetch`，或者在搜索摘要不足时核对原文。一次回答中可续读最近一页，返回标题、Markdown 正文片段和下一段偏移。不要提交带私人信息、登录凭据或访问令牌的链接。
- **配图**由助手按问题判断。询问如何从外观辨认、比较或理解空间关系时，无需特意要求配图。助手优先用本书或论文的原图，缺少合适原图时可以调用 `imageSearch` 找外部示例。通常选一张，两个对象各选一张。单纯查询事实、计算或概括文字时默认不搜图。只有图注时，助手应说明依据。点击回答中的配图可以放大，外部图附来源页。只读本地书图无需开通 DeepSeek。
- **以图搜图**可以使用公开图片 URL、本轮图片附件或本地图。上传本地图片前每次都会询问，指定区域时也会发送整张图片。公网链接、检索词和获准上传的图片会提交到 DeepSeek，相应调用按其服务规则计费。关闭联网服务后不再提供 DeepSeek 搜图和抓取工具。

可用以下三种问题体验差异。

1. 「用两句话概括这一节。」一般无需配图。
2. 「书中图 3 在解释什么？把原图放在对应解释旁。」优先引用书内图片。
3. 上传一张图片后问「这张图最初出自哪里？请帮我反向搜图，读一下最可信的来源页。」确认后搜图，需要时读网页核对。

开发时可运行 `node scripts/test-deepseek-web.mjs` 和 Rust 的 `cargo test --lib web_search`。三个桌面助手均通过 `registry.ts` 获得工具。消息保留工具返回的图片引用，文献图从本机读取，已采用或查看的网络图缓存在应用附件目录。临时下载链接不写入消息。未缓存的链接失效后仍可根据图注和来源页查找。Markdown、HTML、PNG 导出按需嵌入图片，缺图、SVG 或超出 32 MiB 图片预算时保留图注及来源。

接口见 [DeepSeek 搜索及图片链接说明](https://api-docs.deepseek.com/zh-cn/guides/search/) 和 [Fetch](https://api-docs.deepseek.com/zh-cn/api/fetch/)。

**科研搜索（Sciverse，2026-09-05 起）**：`core/sciverse.rs` 走 OpenDataLab 科学证据数据层（`https://api.sciverse.space`，Bearer Token 从 keyring `sciverse:token` 取，前端不传密钥）；前端工具为 shared 的 `sciverseSearch`（`ai/tools/sciverse-search.ts`），返回带论文标题/页码/偏移坐标的原文证据片段。设置页「科研搜索」开关+Token（`settings/sciverse-settings.tsx`），未启用时工具报错引导开启；结果查看器 `tools/sciverse-viewer.tsx` 与 webSearch 同链路（目录牌转发卡在 prompt-kit/tool.tsx 的 effectiveType 还原）。工具分工口径：学术证据检索走它，通用网页/实时资讯仍走 webSearch（两边 description 与三个 scope 的系统策略段均已互相标注）。

## 10. 附：消息清洗与 UI 展示细节

**sendMessages 内的消息清洗管线**（`custom-chat-transport.ts`）：

1. `processQuoteMessages` 处理引用消息，随后按模型视觉能力处理附件与预算。
2. `sanitizeMessageParts` 清理 part 结构；`sanitizeLegacyMcpHistoryImages` 只处理请求开始前的旧 raw MCP 历史。
3. `adaptToolHistoryForRequest` 在请求副本中适配 direct↔directory，不删除未知/已下线工具，保留 output、toolCallId、approval/metadata。
4. `withUnavailableDynamicHistoryStubs` 仅为缺失的 dynamic:false 工具提供转换副本 stub；live 工具面不变。
5. `await convertToModelMessages(..., { tools: conversionTools, ignoreIncompleteToolCalls: true })` 完成异步转换并容忍中断调用；UI/DB 原消息不变。

**工具的 UI 展示**：工具名即 UI 名的映射表 `TOOL_NAME_MAP` 在 `components/side-chat/chat-messages.tsx:38`，未收录的工具 fallback 显示原始名（:516）；MCP 工具显示名带 `[server名]` 前缀。

**附件上传管线**（2026-09-17，三层 + 引擎兜底）：入口 = 回形针（全类型）/ Tauri 原生拖拽（落点按"面板 rect 包含 + 可见性 + 视口相交"归属——保活面板 rect 重叠，不看可见性会被多面板重复处理）/ Ctrl+V 图片。分流在 `use-chat-state.ts` 的 `handleAddFiles`：图片走 J2 视觉闸；文本类 ≤32KB inline 注入 quote part；`isMarkitdownCandidate`（pdf/docx/pptx/xlsx/epub/html 等）→ sageread_markitdown sidecar 转 md 后 inline/ref（阈值同）；空产出/失败且为 PDF → `ocr_pdf_for_attachment`（MinerU 优先、PaddleOCR 兜底，token 读 `converter-store`，未配置则保留登记 + 文案引导）；其余复制进 `attachments/files/` 登记绝对路径（⟦文件N⟧ 标记 + quote part 附 readLocalFile 指引）。落盘同 D4 图片契约（attachment:// 引用按需物化，threads 表不吃字节）。

**MCP 配置版本迁移**：`store/mcp-store.ts:69-90`——persist v1→v2 把 scope 单值升成数组、补 headers/source 字段；UI 入口在 AI Hub 第四个 tab（`pages/skills/`），市场安装弹窗为 `tabs/mcp-market-dialog.tsx`。

## 11. 文档与代码不一致清单

1. keyring service 名：ecosystem-plan A1 写 `com.xincmm.sageread`，实际 `com.bettersageread.app`（`secrets/mod.rs:18`）；向量密钥账户为 `vector-model:{modelId}`
2. MCP Registry 字段大小写：文档写 snake_case，实测 camelCase（见第 5 节）
3. `@ai-sdk/mcp` 依赖：文档预判要新增，实际无需（`mcp-manager.ts:5-8`）
4. 上下文窗口参数以 `ai/providers/context-window.ts` 为准：按模型窗口计算高低水位，未知模型默认 1M，floor=10；旧 roadmap 的固定 256k/128k 描述已过时。
5. `skills.scope` 两处缺省口径不一：DB 迁移默认 `'both'`（`database.rs:120`），而模型 `from_db_row` 的 fallback 是 `"reader,central"`（`skills/models.rs:65`）——这是技能作用域的旧值残留，与文档工具 New/Legacy 无关。
6. roadmap P1.5 的 central 工具数量是历史快照；当前以 registry 实际组装为准，central 还包含两种模式均可用的论文 extras，不再用固定数量描述。
7. 一致项抽验（无出入）：三档命名、`{{secret:NAME}}` 正则（Rust `secrets/mod.rs:106` 与前端 `skill-import-service.ts:155` 一致）、迁移标记 `secretsMigratedTo:keyring`、审计脱敏模式清单、确认卡三挂载点、I2 双端点与 token 模型
