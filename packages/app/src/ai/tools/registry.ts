import type { RetrievalScope } from "@/constants/retrieval-scope";
import { getWebAccess } from "@/services/deepseek-access";
import { useLibraryStore } from "@/store/library-store";
/**
 * 工具注册框架：按 Agent 角色（central / reader / paper）动态组装工具集。
 *
 * - central（全局助手）：shared + central 工具，拥有全局操作权限
 * - reader（阅读助手）：shared + reader 工具，聚焦内容理解
 * - paper（论文助手）：shared + 论文工具，基础层直接读 paper.md，增强层按向量能力门控
 * - mcp：外部 MCP Server 工具需异步连接，在 custom-chat-transport.ts 调 getMcpToolsForScope() 后
 *   与本函数返回值合并（见 src/ai/mcp/mcp-manager.ts），不在此同步组装
 */
import { useLlamaStore } from "@/store/llama-store";
import type { Tool, UIMessage } from "ai";
import {
  askAppHelpTool,
  convertPdfTool,
  downloadFileTool,
  editFileTool,
  exportNotesTool,
  extractZipTool,
  httpRequestTool,
  importBookTool,
  importFontTool,
  importPaperTool,
  manageBookTool,
  manageMcpTool,
  managePaperFoldersTool,
  managePreferencesTool,
  manageSecretsTool,
  manageSkillTool,
  manageSyncTool,
  manageTagsTool,
  manageThreadsTool,
  presentTool,
  processPaperTool,
  readLocalFileTool,
  runCommandTool,
  searchDevDocsTool,
  searchFilesTool,
  switchModelTool,
  translateBookTool,
  trashManagerTool,
  vectorizeBookTool,
  writeFileTool,
} from "./central";
import { createImageSearchTool, createWebFetchTool } from "./deepseek-web";
import { createGetDocumentInfoTool } from "./document/get-document-info";
import { getDocumentToolMode } from "./document/mode";
import { createReadDocumentTool } from "./document/read-document";
import { createSearchLibraryTool } from "./document/search-library";
import {
  createGetCitationGraphTool,
  createGetCitationsTool,
  createGetFiguresTool,
  createPaperContextTool,
  createPaperFullTool,
  createPaperInfoTool,
  createPaperSearchTool,
  createPaperSectionTool,
  createPaperTocTool,
  createRagContextTool,
  createRagRangeTool,
  createRagSearchTool,
  createRagTocTool,
  createReadBookSectionTool,
  getBooksTool,
  getReadingStatsTool,
  getSkillsTool,
  mindmapTool,
  notesTool,
  readImageTool,
  sciverseSearchTool,
  viewImagesTool,
  webSearchTool,
} from "./index";
import { createManageNotesTool } from "./manage-notes";
import { createReadThreadTool } from "./read-thread";
import { createGetReadingPositionTool, createReadAtReadingPositionTool } from "./reading-position";

// ==================== 类型定义 ====================

export type ToolScope = "central" | "reader" | "shared" | "mcp";

export interface ToolRegistration {
  name: string;
  scope: ToolScope;
  tool: Tool;
  description: string;
}

export type AgentScope = "central" | "reader" | "paper";

export interface ToolContext {
  /** 本轮用户图片，留在工具闭包内，模型只能用序号请求反搜。 */
  imageAttachments?: string[];
  bookId?: string;
  /** 论文助手：当前论文 id（books 表中 format='MARKDOWN' 的行） */
  paperId?: string;
  /** 用户划定的检索范围（阅读/论文侧栏下拉；按书/按论文持久化）。同时约束向量检索与文档直读。 */
  retrievalScope?: RetrievalScope;
  /** 旧版论文工具 paperSearch 的检索范围（null = 全部论文；数组 = 限定论文集合；仅 legacy 模式使用） */
  paperScopeIds?: string[] | null;
  /** 当前对话 id（useChatState 每轮注入；readThread 的缺省锚点。新对话首条消息时为空） */
  threadId?: string;
  /** 本次请求的未压缩路径。重生成早期回答时，落库的路径仍含原回答和后续问答。 */
  threadMessages?: UIMessage[];
}

// ==================== 注册表 ====================

const registry: ToolRegistration[] = [];

export function registerTool(reg: ToolRegistration): void {
  const existing = registry.findIndex((r) => r.name === reg.name);
  if (existing >= 0) {
    registry[existing] = reg;
  } else {
    registry.push(reg);
  }
}

export function registerTools(regs: ToolRegistration[]): void {
  for (const reg of regs) {
    registerTool(reg);
  }
}

// ==================== 共享工具（两种 Agent 均可用） ====================

registerTools([
  {
    name: "notes",
    scope: "shared",
    tool: notesTool as Tool,
    description: "查询用户标注（划线与想法）",
  },
  {
    name: "getBooks",
    scope: "shared",
    tool: getBooksTool as Tool,
    description: "查询书籍列表和基本信息",
  },
  {
    name: "getReadingStats",
    scope: "shared",
    tool: getReadingStatsTool as Tool,
    description: "获取阅读统计数据",
  },
  {
    name: "getSkills",
    scope: "shared",
    tool: getSkillsTool as Tool,
    description: "获取可用技能列表",
  },
  {
    name: "mindmap",
    scope: "shared",
    tool: mindmapTool as Tool,
    description: "生成思维导图",
  },
  {
    name: "webSearch",
    scope: "shared",
    tool: webSearchTool as Tool,
    description: "网络搜索",
  },
  {
    name: "sciverseSearch",
    scope: "shared",
    tool: sciverseSearchTool as Tool,
    description: "科研搜索（学术证据检索）",
  },
  // P1 · 工作区文件/执行工具（2026-08-05 拍板下放：reader/paper 读着读着整理笔记落盘是直觉场景；
  // 安全分档由 transport 的 tool-guard 统一包装，三 scope 一致生效；网络外发类仍锁 central）
  {
    name: "readLocalFile",
    scope: "shared",
    tool: readLocalFileTool as Tool,
    description: "读取本地文件（行号分页）/列出目录",
  },
  {
    name: "present",
    scope: "shared",
    tool: presentTool as Tool,
    description: "明确交付真实存在且获准读取的成果文件（不自动收集新建文件或测试脚本）",
  },
  {
    name: "writeFile",
    scope: "shared",
    tool: writeFileTool as Tool,
    description: "写入本地文件（工作区内静默，界外确认）",
  },
  {
    name: "editFile",
    scope: "shared",
    tool: editFileTool as Tool,
    description: "精确编辑本地文件局部内容（oldString 唯一性校验）",
  },
  {
    name: "searchFiles",
    scope: "shared",
    tool: searchFilesTool as Tool,
    description: "工作区内搜索文件（glob 按名 / grep 按内容）",
  },
  {
    name: "runCommand",
    scope: "shared",
    tool: runCommandTool as Tool,
    description: "在工作区执行命令行（超时/截断/审计日志）",
  },
  {
    name: "exportNotes",
    scope: "shared",
    tool: exportNotesTool as Tool,
    description: "导出书籍划线与笔记为 Markdown",
  },
  {
    name: "askAppHelp",
    scope: "shared",
    tool: askAppHelpTool as Tool,
    description: "Better SageRead 使用帮助问答（检索内置使用手册）",
  },
  {
    name: "readImage",
    scope: "shared",
    tool: readImageTool as Tool,
    description: "查看单张图片（本地绝对路径 / 聊天附件引用 attachment://）",
  },
  // 批量看图（2026-10-22）：一次工具结果返回多张图，模型才能在一次请求里综合 >3 张图。
  // 三 scope 共享（reader/paper/central 都要看图）；图片字节经 tool-image-cache + 图片桥流转，
  // 目录牌模式下 UI/DB 只留文本占位。
  {
    name: "viewImages",
    scope: "shared",
    tool: viewImagesTool as Tool,
    description: "一次查看多张图片（1–6 张，批量返回，便于多图综合/对比）",
  },
]);

// ==================== 全局助手专属工具 ====================

registerTools([
  {
    name: "manageBook",
    scope: "central",
    tool: manageBookTool as Tool,
    description: "书籍管理（删除入回收站/打开/重置进度）",
  },
  {
    name: "convertPdf",
    scope: "central",
    tool: convertPdfTool as Tool,
    description: "PDF 转 EPUB 并入库",
  },
  {
    name: "importBook",
    scope: "central",
    tool: importBookTool as Tool,
    description: "从本地路径导入书籍",
  },
  {
    name: "importPaper",
    scope: "central",
    tool: importPaperTool as Tool,
    description: "解析单篇论文全文（PDF 或 XML）并导入文献库（paper.md 链路，非书库）",
  },
  {
    name: "manageSync",
    scope: "central",
    tool: manageSyncTool as Tool,
    description: "备份与同步（立即备份/备份列表/恢复/立即同步/同步偏好）",
  },
  {
    name: "searchDevDocs",
    scope: "central",
    tool: searchDevDocsTool as Tool,
    description: "检索开发者 wiki（架构/数据模型/同步协议/Agent 系统/解析管线实现细节）",
  },
  {
    name: "vectorizeBook",
    scope: "central",
    tool: vectorizeBookTool as Tool,
    description: "向量化索引（支持批量）",
  },
  {
    name: "manageTags",
    scope: "central",
    tool: manageTagsTool as Tool,
    description: "创建/分配/移除标签",
  },
  {
    name: "trashManager",
    scope: "central",
    tool: trashManagerTool as Tool,
    description: "恢复或彻底删除回收站书籍",
  },
  {
    name: "managePreferences",
    scope: "central",
    tool: managePreferencesTool as Tool,
    description: "偏好设置（主题/明暗模式、阅读偏好、界面偏好）",
  },
  {
    name: "switchModel",
    scope: "central",
    tool: switchModelTool as Tool,
    description: "查看与切换聊天/辅助模型",
  },
  {
    name: "manageThreads",
    scope: "central",
    tool: manageThreadsTool as Tool,
    description: "对话管理（列表/搜索/标星/改名/删除/导出）",
  },
  {
    name: "importFont",
    scope: "central",
    tool: importFontTool as Tool,
    description: "从本地路径导入阅读字体",
  },
  {
    name: "httpRequest",
    scope: "central",
    tool: httpRequestTool as Tool,
    description: "通用 HTTP 请求（对接任意第三方 API）",
  },
  {
    name: "downloadFile",
    scope: "central",
    tool: downloadFileTool as Tool,
    description: "从 URL 下载文件到本地",
  },
  {
    name: "extractZip",
    scope: "central",
    tool: extractZipTool as Tool,
    description: "解压 ZIP 文件到目录",
  },
  {
    name: "manageSkill",
    scope: "central",
    tool: manageSkillTool as Tool,
    description: "创建/更新/启用停用/删除 AI 技能",
  },
  {
    name: "manageSecrets",
    scope: "central",
    tool: manageSecretsTool as Tool,
    description: "密钥保管箱管理（列名/保存/删除，无读出真值能力）",
  },
  {
    name: "manageMcp",
    scope: "central",
    tool: manageMcpTool as Tool,
    description: "管理 MCP 服务器配置（新增/修改/启停/删除）",
  },
  {
    name: "managePaperFolders",
    scope: "central",
    tool: managePaperFoldersTool as Tool,
    description: "文献库文件夹管理（查看/创建/重命名/删除/移动/归档论文）",
  },
  {
    name: "processPaper",
    scope: "central",
    tool: processPaperTool as Tool,
    description: "文献库论文翻译与句词对齐（status/translate/align；translate 自动带对齐）",
  },
  {
    name: "translateBook",
    scope: "central",
    tool: translateBookTool as Tool,
    description: "书籍（EPUB）全书翻译与译本状态查询（status/translate；默认续翻，force 全量重翻，自动带句对齐）",
  },
  {
    name: "manageNotes",
    scope: "central",
    tool: createManageNotesTool() as Tool,
    description: "笔记面板管理（列出/读取/新建/修改/星标/导出；长文笔记，非划线标注）",
  },
]);

// ==================== 工具组装 ====================

/**
 * 根据 Agent 角色和上下文动态组装工具集
 */
export function getToolsForScope(agentScope: AgentScope, context?: ToolContext): Record<string, Tool> {
  const tools: Record<string, Tool> = {};
  // P1-2 文档工具可见性：new=只暴露通用原语；legacy=旧工具（回退位）。
  const docToolMode = getDocumentToolMode();
  const useLegacyDocTools = docToolMode === "legacy";
  const useNewDocTools = docToolMode === "new";

  // 1. 注入共享工具（2026-10-23 用户拍板：new 模式也恢复文件五件套，reader/paper 不再隐藏
  // 工作区/命令类工具；写/命令仍由 tool-guard 的确认卡裁决。目录牌/守卫顺序不变。）
  for (const reg of registry) {
    if (reg.scope === "shared") {
      tools[reg.name] = reg.tool;
    }
  }

  // 2. 注入角色专属工具
  for (const reg of registry) {
    if (reg.scope === agentScope) {
      tools[reg.name] = reg.tool;
    }
  }

  const { desktop: illustrations, toolsAvailable } = getWebAccess();
  if (toolsAvailable) {
    tools.webFetch = createWebFetchTool() as Tool;
    tools.imageSearch = createImageSearchTool(context?.imageAttachments ?? []) as Tool;
  }

  // 2.5 对话召回（上下文工厂，三 scope 通用）：有当前对话才注入——新对话首条消息时
  // currentThread 尚未建立，"本次对话"不存在，工具无意义（此时上下文里也没有可召回的早期内容）
  if (context?.threadId) {
    tools.readThread = createReadThreadTool(context.threadId, context.threadMessages) as Tool;
  }

  // 3. 阅读助手专属：RAG 工具（需要 bookId + 向量能力 + 本书已建索引）+ 章节直读兜底（常驻；
  // 全局有向量能力 ≠ 本书已建索引——未建索引时 rag* 报原始路径错误误导模型，故按书门控。
  // 注意状态源是 booksWithStatus（library 是 Book[] 无 status 字段，读它门控永远为假）
  if (agentScope === "reader" && context?.bookId) {
    const hasVectorCapability = useLlamaStore.getState().hasVectorCapability();
    const bookIndexed =
      useLibraryStore.getState().booksWithStatus.find((b) => b.id === context.bookId)?.status?.metadata?.vectorization
        ?.status === "success";
    if (useLegacyDocTools) {
      if (hasVectorCapability && bookIndexed) {
        tools.ragSearch = createRagSearchTool(context.bookId) as Tool;
        tools.ragToc = createRagTocTool(context.bookId) as Tool;
        tools.ragContext = createRagContextTool(context.bookId) as Tool;
        tools.ragRange = createRagRangeTool(context.bookId) as Tool;
      }
      tools.readBookSection = createReadBookSectionTool(context.bookId) as Tool;
      tools.readAtReadingPosition = createReadAtReadingPositionTool("reader", context.bookId) as Tool;
    }
    // 阅读位置桥（常驻；new 模式作为结构化字段的逃生口）
    tools.getReadingPosition = createGetReadingPositionTool("reader", context.bookId) as Tool;
    // P1 通用阅读原语（DocRef + 锚点）：可读任意书/论文；searchLibrary 覆盖论文库
    if (useNewDocTools) {
      const readerDocCtx = {
        illustrations,
        scope: "reader" as const,
        currentId: context.bookId,
        retrievalScope: context.retrievalScope,
      };
      tools.readDocument = createReadDocumentTool(readerDocCtx) as Tool;
      tools.getDocumentInfo = createGetDocumentInfoTool(readerDocCtx) as Tool;
      tools.searchLibrary = createSearchLibraryTool(readerDocCtx) as Tool;
    }
    // 笔记面板（绑定当前书；create/update 由 tool-guard 弹确认卡）
    tools.manageNotes = createManageNotesTool(context.bookId) as Tool;
  }

  // 4. 论文助手专属：基础层结构工具（始终可用，直接读 paper.md）+ 增强层语义检索（向量能力门控）
  if (agentScope === "paper" && context?.paperId) {
    const paperDocCtx = {
      illustrations,
      scope: "paper" as const,
      currentId: context.paperId,
      retrievalScope: context.retrievalScope,
    };
    if (useLegacyDocTools) {
      tools.getPaperToc = createPaperTocTool(context.paperId) as Tool;
      tools.readPaperSection = createPaperSectionTool(context.paperId) as Tool;
      tools.readAtReadingPosition = createReadAtReadingPositionTool("paper", context.paperId) as Tool;
      tools.readPaperFull = createPaperFullTool(context.paperId) as Tool;
      tools.getPaperInfo = createPaperInfoTool(context.paperId) as Tool;
    }
    // 阅读位置桥（常驻；new 模式作为结构化字段的逃生口）
    tools.getReadingPosition = createGetReadingPositionTool("paper", context.paperId) as Tool;
    // 领域锚点工具保留（图片/引用不是通用原语能替代的）
    tools.getCitations = createGetCitationsTool(context.paperId, paperDocCtx) as Tool;
    tools.getFigures = createGetFiguresTool(context.paperId, paperDocCtx) as Tool;
    // P1 通用阅读原语（DocRef + 锚点）：可读圈内任意论文/书籍；searchLibrary 在用户圈定范围内检索
    if (useNewDocTools) {
      tools.readDocument = createReadDocumentTool(paperDocCtx) as Tool;
      tools.getDocumentInfo = createGetDocumentInfoTool(paperDocCtx) as Tool;
      tools.searchLibrary = createSearchLibraryTool(paperDocCtx) as Tool;
      tools.getCitationGraph = createGetCitationGraphTool(paperDocCtx) as Tool;
    }
    // 笔记面板（绑定当前论文；create/update 由 tool-guard 弹确认卡）
    tools.manageNotes = createManageNotesTool(context.paperId) as Tool;

    if (useLegacyDocTools) {
      const hasVectorCapability = useLlamaStore.getState().hasVectorCapability();
      if (hasVectorCapability) {
        tools.paperSearch = createPaperSearchTool(context.paperScopeIds ?? null) as Tool;
        tools.paperContext = createPaperContextTool() as Tool;
      }
    }
  }

  // 5. 全局助手：文献库语义检索下放 central（P4-3；向量能力门控，全库范围——
  // central 无「当前论文」上下文，paperIds 恒 null，返回自带篇目标题供引用标注）
  if (useLegacyDocTools && agentScope === "central" && useLlamaStore.getState().hasVectorCapability()) {
    tools.paperSearch = createPaperSearchTool(null, "central") as Tool;
    tools.paperContext = createPaperContextTool() as Tool;
  }

  // 5.5 central 论文 extras 两种模式常驻；没有绑定论文，调用时必须显式传 doc=paper:<id>。
  if (agentScope === "central") {
    const centralDocCtx = { scope: "central" as const, illustrations };
    tools.getCitations = createGetCitationsTool(undefined, centralDocCtx) as Tool;
    tools.getFigures = createGetFiguresTool(undefined, centralDocCtx) as Tool;
    if (useNewDocTools) {
      tools.readDocument = createReadDocumentTool(centralDocCtx) as Tool;
      tools.getDocumentInfo = createGetDocumentInfoTool(centralDocCtx) as Tool;
      tools.searchLibrary = createSearchLibraryTool(centralDocCtx) as Tool;
      tools.getCitationGraph = createGetCitationGraphTool(centralDocCtx) as Tool;
    }
  }

  // 6. MCP 工具注入点（批次 B3）：远程 MCP 工具需异步连接且生命周期跟随单次聊天请求
  // （流结束要 closeAll），故不在此同步函数合并，而在 custom-chat-transport.ts 里
  // 调 getMcpToolsForScope() 后与本函数返回值合并，见 src/ai/mcp/mcp-manager.ts。

  return tools;
}

/**
 * 获取指定角色下所有工具的注册信息（用于系统提示词生成）
 */
export function getToolDescriptions(agentScope: AgentScope): string[] {
  const descriptions: string[] = [];
  if (getWebAccess().toolsAvailable) {
    descriptions.push("- webFetch: 读取公开网页正文", "- imageSearch: 以文搜图或以图搜图");
  }

  for (const reg of registry) {
    if (reg.scope === "shared" || reg.scope === agentScope) {
      descriptions.push(`- ${reg.name}: ${reg.description}`);
    }
  }

  const docToolMode = getDocumentToolMode();
  // 上下文工厂创建的文档工具按实际模式列出，避免推荐当前不可用的调用面。
  if (agentScope === "paper") {
    if (docToolMode === "new") {
      descriptions.push(
        "- readDocument: 按 doc 读取论文/书籍原文窗口",
        "- getDocumentInfo: 获取文档元数据、目录与索引状态",
        "- searchLibrary: 在用户圈定范围内检索书籍与论文",
        "- getCitationGraph: 查询论文在库内的引用关系",
      );
    } else if (docToolMode === "legacy") {
      descriptions.push(
        "- getPaperToc: 获取当前论文的目录结构",
        "- readPaperSection: 按标题读取当前论文小节正文",
        "- readPaperFull: 通读当前论文全文",
        "- getPaperInfo: 获取当前论文元数据",
        "- readAtReadingPosition: 按当前位置读取 paper.md 原文窗口（可 before/after 扩窗、next_offset 续读）",
      );
      if (useLlamaStore.getState().hasVectorCapability()) {
        descriptions.push("- paperSearch: 文献库语义检索（范围由用户选择）");
        descriptions.push("- paperContext: 扩展 paperSearch 命中片段的前后上下文");
      }
    }
    descriptions.push(
      "- getCitations: 提取当前论文的参考文献列表",
      "- getFigures: 提取当前论文的图片清单（图注与所在小节）",
      "- getReadingPosition: 获取用户当前阅读位置（精确坐标：paper.md 字符偏移 + 估算分块区间 + 进度）",
      "- manageNotes: 笔记面板管理（列出/读取/新建/修改/星标/导出当前论文的笔记）",
    );
  }

  if (agentScope === "central") {
    descriptions.push(
      "- getCitations: 提取指定论文的参考文献列表（必须显式传 doc=paper:<id>）",
      "- getFigures: 提取指定论文的图片清单（必须显式传 doc=paper:<id>）",
    );
    if (docToolMode === "new") {
      descriptions.push(
        "- readDocument: 按显式 doc 读取论文/书籍原文窗口",
        "- getDocumentInfo: 获取指定文档的元数据、目录与索引状态",
        "- searchLibrary: 跨书库与论文库检索",
        "- getCitationGraph: 查询指定论文在库内的引用关系",
      );
    } else if (docToolMode === "legacy" && useLlamaStore.getState().hasVectorCapability()) {
      descriptions.push("- paperSearch: 文献库语义检索（全库范围，跨论文主题检索/按主题找论文）");
      descriptions.push("- paperContext: 扩展 paperSearch 命中片段的前后上下文");
    }
  }

  // 对话召回（readThread 为工厂创建，注入条件=context.threadId，聊天场景下除新对话首条外恒注入）
  descriptions.push(
    "- readThread: 召回对话完整问答（仅用户/AI 消息；缺省当前对话；整理对话笔记或回顾被压缩截断的早期内容前必用）",
  );

  return descriptions;
}
