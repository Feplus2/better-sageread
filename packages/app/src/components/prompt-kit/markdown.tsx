import { normalizeAnswerImageRefs } from "@/ai/utils/answer-images";
import { classifyFileLink } from "@/ai/utils/local-file-link";
import { processTextWithAnnotations } from "@/components/markdown";
import { cn } from "@/lib/utils";
import { getFullPathFromAppData } from "@/utils/path";
import { convertFileSrc } from "@tauri-apps/api/core";
import "katex/dist/katex.min.css";
import { marked } from "marked";
import { createContext, memo, useContext, useEffect, useId, useMemo, useState } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkBreaks from "remark-breaks";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { CodeBlock, CodeBlockCode } from "./code-block";
import { LocalFileAnchor, LocalFileLinkContext } from "./local-file-anchor";
import { normalizeMathDelimiters } from "./math-delimiters";

export type MarkdownProps = {
  children: string;
  id?: string;
  className?: string;
  components?: Partial<Components>;
};

/** 桌面聊天传入本条消息的图片解析器。普通 Markdown 和移动端不依赖联网或文件工具。 */
type AnswerImageRenderer = ((src: string, alt?: string) => React.ReactNode) & {
  normalizeLocal?: (text: string) => string;
};
export const AnswerImagesContext = createContext<AnswerImageRenderer | null>(null);

function parseMarkdownIntoBlocks(markdown: string, isAnswer: boolean): string[] {
  const tokens = marked.lexer(normalizeMathDelimiters(markdown));
  return tokens.flatMap((token) => {
    if (isAnswer && token.type === "paragraph") token.raw = normalizeAnswerImageRefs(token.raw);
    // remark-math 只把多行 $$…$$ 识别为行间公式，整段一行的 $$…$$ 会被当行内公式——
    // 行内模式下 \tag 直接让 KaTeX 抛错、整行源码红外泄（模型把长 display 公式拆成
    // 连续多行 $$…$$ 输出时必现）。把段落里"整行都是 $$…$$"的行逐行提升为多行形式，
    // 让行间公式正确出 .katex-display；行内混排与多行 $$ 块原样保留。
    if (token.type === "paragraph" && token.raw.includes("$$")) {
      const raw = token.raw.replace(/\n+$/, "");
      const blocks: string[] = [];
      let textLines: string[] = [];
      const flushText = () => {
        if (textLines.length > 0) {
          blocks.push(textLines.join("\n"));
          textLines = [];
        }
      };
      for (const line of raw.split("\n")) {
        const m = line.match(/^\s*\$\$([^\n]+?)\$\$\s*$/);
        if (m) {
          flushText();
          blocks.push(`$$\n${m[1]}\n$$`);
        } else {
          textLines.push(line);
        }
      }
      flushText();
      return blocks;
    }
    return [token.raw];
  });
}

function extractLanguage(className?: string): string {
  if (!className) return "plaintext";
  const match = className.match(/language-(\w+)/);
  return match ? match[1] : "plaintext";
}

// 检查是否是相对于appDataDir的路径
function isAppDataRelativePath(src: string): boolean {
  return src.startsWith("books/");
}

const INITIAL_COMPONENTS: Partial<Components> = {
  code: function CodeComponent({ className, children, ...props }) {
    const isInline =
      !props.node?.position?.start.line || props.node?.position?.start.line === props.node?.position?.end.line;

    if (isInline) {
      return (
        <span
          className={cn("chat-inline-code rounded-sm bg-primary-foreground px-1 font-mono text-sm", className)}
          {...props}
        >
          {children}
        </span>
      );
    }

    const language = extractLanguage(className);

    return (
      <CodeBlock className={cn("chat-code-block", className)} code={children as string} language={language}>
        <CodeBlockCode code={children as string} language={language} />
      </CodeBlock>
    );
  },
  pre: function PreComponent({ children }) {
    return <>{children}</>;
  },
  text: function TextComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "span");
  },
  span: function SpanComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "span");
  },
  p: function ParagraphComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "p");
  },
  div: function DivComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "div");
  },
  strong: function StrongComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "strong");
  },
  em: function EmComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "em");
  },
  li: function LiComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "li");
  },
  ul: function UlComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "ul");
  },
  ol: function OlComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "ol");
  },
  blockquote: function BlockquoteComponent({ children, ...props }) {
    return processTextWithAnnotations(children, props, "blockquote");
  },
  h1: function H1Component({ children, ...props }) {
    return processTextWithAnnotations(children, props, "h1");
  },
  h2: function H2Component({ children, ...props }) {
    return processTextWithAnnotations(children, props, "h2");
  },
  h3: function H3Component({ children, ...props }) {
    return processTextWithAnnotations(children, props, "h3");
  },
  h4: function H4Component({ children, ...props }) {
    return processTextWithAnnotations(children, props, "h4");
  },
  h5: function H5Component({ children, ...props }) {
    return processTextWithAnnotations(children, props, "h5");
  },
  h6: function H6Component({ children, ...props }) {
    return processTextWithAnnotations(children, props, "h6");
  },
};

const MemoizedMarkdownBlock = memo(
  function MarkdownBlock({
    content,
    components = INITIAL_COMPONENTS,
  }: {
    content: string;
    components?: Partial<Components>;
  }) {
    const onOpenLocalFile = useContext(LocalFileLinkContext);
    return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks, remarkCjkFriendly, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={components}
        urlTransform={(value, key, node) =>
          onOpenLocalFile && key === "href" && node.tagName === "a" && classifyFileLink(value).kind === "local"
            ? value
            : defaultUrlTransform(value)
        }
      >
        {content}
      </ReactMarkdown>
    );
  },
  function propsAreEqual(prevProps, nextProps) {
    return prevProps.content === nextProps.content;
  },
);

MemoizedMarkdownBlock.displayName = "MemoizedMarkdownBlock";

function MarkdownComponent({ children, id, className, components }: MarkdownProps) {
  const generatedId = useId();
  const blockId = id ?? generatedId;
  const renderer = useContext(AnswerImagesContext);
  const isAnswer = Boolean(renderer);
  const content = renderer?.normalizeLocal?.(children) ?? children;
  const blocks = useMemo(() => parseMarkdownIntoBlocks(content, isAnswer), [content, isAnswer]);

  const finalComponents = useMemo(() => {
    const imgComponent = function ImgComponent({
      src,
      alt,
      ...props
    }: { src?: string; alt?: string; [key: string]: any }) {
      const renderAnswerImage = useContext(AnswerImagesContext);
      const [resolvedSrc, setResolvedSrc] = useState<string>(src || "");

      useEffect(() => {
        if (!src || renderAnswerImage) {
          return;
        }

        // 处理相对于appDataDir的路径
        if (isAppDataRelativePath(src)) {
          getFullPathFromAppData(src)
            .then((fullPath) => {
              const tauriSrc = convertFileSrc(fullPath);
              setResolvedSrc(tauriSrc);
            })
            .catch((error) => {
              console.warn(`Failed to resolve app-data path: ${src}`, error);
              setResolvedSrc(src);
            });
        } else {
          // 其他路径直接使用
          setResolvedSrc(src);
        }
      }, [src, renderAnswerImage]);

      if (renderAnswerImage) return renderAnswerImage(src ?? "", alt);
      return <img src={resolvedSrc} alt={alt} {...props} />;
    };

    return {
      ...INITIAL_COMPONENTS,
      img: imgComponent,
      a: ({ href, children, title }: { href?: string; children?: React.ReactNode; title?: string }) => (
        <LocalFileAnchor href={href} title={title}>
          {children}
        </LocalFileAnchor>
      ),
      ...components,
    };
  }, [components]);

  return (
    <div className={className}>
      {blocks.map((block, index) => (
        <MemoizedMarkdownBlock key={`${blockId}-block-${index}`} content={block} components={finalComponents} />
      ))}
    </div>
  );
}

const Markdown = memo(MarkdownComponent);
Markdown.displayName = "Markdown";

export { Markdown };
