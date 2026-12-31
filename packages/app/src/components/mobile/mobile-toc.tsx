import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import type { MobileTocTreeNode } from "@/components/mobile/mobile-reader-utils";
import { Check, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

function pathTo(
  nodes: MobileTocTreeNode[],
  activeValue: string,
  getValue: (node: MobileTocTreeNode) => string = (node) => node.id,
  trail: string[] = [],
): string[] | null {
  for (const node of nodes) {
    const next = [...trail, node.id];
    if (getValue(node) === activeValue || node.id === activeValue) return next;
    const child = pathTo(node.children, activeValue, getValue, next);
    if (child) return child;
  }
  return null;
}

function contains(
  nodes: MobileTocTreeNode[],
  activeValue: string,
  getValue: (node: MobileTocTreeNode) => string = (node) => node.id,
): boolean {
  return nodes.some(
    (node) =>
      getValue(node) === activeValue || node.id === activeValue || contains(node.children, activeValue, getValue),
  );
}

function TocNode({
  node,
  activeValue,
  ancestorsOpen,
  expanded,
  getValue,
  onToggle,
  onSelect,
}: {
  node: MobileTocTreeNode;
  activeValue: string;
  ancestorsOpen: boolean;
  expanded: Set<string>;
  getValue: (node: MobileTocTreeNode) => string;
  onToggle: (id: string) => void;
  onSelect: (node: MobileTocTreeNode) => void;
}) {
  const hasChildren = node.children.length > 0;
  const open = expanded.has(node.id);
  const selfActive = Boolean(activeValue) && (getValue(node) === activeValue || node.id === activeValue);
  const ancestorBadge =
    Boolean(activeValue) && hasChildren && !open && ancestorsOpen && contains(node.children, activeValue, getValue);
  const active = selfActive || ancestorBadge;

  return (
    <div className="m-toc-group">
      <div className={`m-toc-row${active ? " is-active" : ""}`}>
        {hasChildren ? (
          <button
            type="button"
            className={`m-toc-expand${open ? " is-open" : ""}`}
            onClick={() => onToggle(node.id)}
            aria-label={open ? `收起${node.text}` : `展开${node.text}`}
          >
            <ChevronRight size={15} />
          </button>
        ) : (
          <span className="m-toc-leaf-spacer" />
        )}
        <button
          type="button"
          className="m-toc-label"
          onClick={() => (hasChildren && !node.href ? onToggle(node.id) : onSelect(node))}
        >
          <span>
            {node.text}
            {node.subtitle ? (
              <span style={{ display: "block", fontSize: 12, color: "var(--ink-tertiary)", fontWeight: 400 }}>
                {node.subtitle}
              </span>
            ) : null}
          </span>
          {active ? <Check size={17} /> : null}
        </button>
      </div>
      {hasChildren ? (
        <div className={`m-toc-children-wrap${open ? " is-open" : ""}`}>
          <div className="m-toc-children">
            {node.children.map((child) => (
              <TocNode
                key={child.id}
                node={child}
                activeValue={activeValue}
                ancestorsOpen={ancestorsOpen && open}
                expanded={expanded}
                getValue={getValue}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function MobileSheetTocTree({
  nodes,
  selectedValue,
  unselectedLabel = "全部章节",
  getValue = (node) => node.text,
  onSelect,
}: {
  nodes: MobileTocTreeNode[];
  selectedValue: string | null;
  unselectedLabel?: string;
  getValue?: (node: MobileTocTreeNode) => string;
  onSelect: (node: MobileTocTreeNode | null) => void;
}) {
  const initialExpanded = useMemo(() => {
    if (!selectedValue) return new Set<string>();
    const path = pathTo(nodes, selectedValue, getValue) ?? [];
    return new Set(path.slice(0, -1));
  }, [getValue, nodes, selectedValue]);
  const [expanded, setExpanded] = useState<Set<string>>(initialExpanded);

  useEffect(() => {
    if (!selectedValue) return;
    const path = pathTo(nodes, selectedValue, getValue) ?? [];
    if (path.length > 1) {
      setExpanded((current) => new Set([...current, ...path.slice(0, -1)]));
    }
  }, [getValue, nodes, selectedValue]);

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="m-sheet-toc-box">
      <div className={`m-toc-row${!selectedValue ? " is-active" : ""}`}>
        <span className="m-toc-leaf-spacer" />
        <button type="button" className="m-toc-label" onClick={() => onSelect(null)}>
          <span>{unselectedLabel}</span>
          {!selectedValue ? <Check size={17} /> : null}
        </button>
      </div>
      {nodes.map((node) => (
        <TocNode
          key={node.id}
          node={node}
          activeValue={selectedValue ?? ""}
          ancestorsOpen
          expanded={expanded}
          getValue={(item) => getValue(item)}
          onToggle={toggle}
          onSelect={(item) => onSelect(item)}
        />
      ))}
    </div>
  );
}

export default function MobileToc({
  nodes,
  activeId,
  onSelect,
  topContent,
}: {
  nodes: MobileTocTreeNode[];
  activeId?: string | null;
  onSelect: (node: MobileTocTreeNode) => void;
  topContent?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!activeId) return;
    const path = pathTo(nodes, activeId) ?? [];
    setExpanded((current) => new Set([...current, ...path.slice(0, -1)]));
  }, [activeId, nodes]);

  return (
    <div className="m-scroll-host">
      <div ref={scrollRef} className="m-aux-scroll">
        {topContent}
        {nodes.length ? (
          nodes.map((node) => (
            <TocNode
              key={node.id}
              node={node}
              activeValue={activeId ?? ""}
              ancestorsOpen
              expanded={expanded}
              getValue={(item) => item.id}
              onToggle={(id) =>
                setExpanded((current) => {
                  const next = new Set(current);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
              onSelect={onSelect}
            />
          ))
        ) : (
          <div className="m-empty-state">当前作品没有可用目录。</div>
        )}
      </div>
      <MobileOverlayScrollbar scrollerRef={scrollRef} />
    </div>
  );
}
