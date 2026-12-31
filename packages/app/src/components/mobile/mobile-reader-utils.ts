export type MobileTocTreeNode = {
  id: string;
  text: string;
  subtitle?: string;
  level: number;
  href?: string;
  children: MobileTocTreeNode[];
};

export function buildMobilePaperToc(items: { id: string; text: string; level: number }[]): MobileTocTreeNode[] {
  const roots: MobileTocTreeNode[] = [];
  const stack: MobileTocTreeNode[] = [];
  for (const item of items) {
    const node: MobileTocTreeNode = { ...item, children: [] };
    while (stack.length && stack.at(-1)!.level >= item.level) stack.pop();
    const parent = stack.at(-1);
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

export function shouldDiscardMobileNote(title: string, content: string): boolean {
  return !title.trim() && !content.trim();
}

export function shouldDismissReaderSelection(popupVisible: boolean, selections: boolean[]): boolean {
  return popupVisible || selections.some(Boolean);
}

export function isMobileDocumentEnd(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = 2,
): boolean {
  return scrollHeight > 0 && scrollTop + clientHeight >= scrollHeight - tolerance;
}
