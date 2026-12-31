import { MobileHighlightSheet, MobileSelectionPill } from "@/components/mobile/mobile-selection-ui";
import { HIGHLIGHT_COLOR_HEX } from "@/services/constants";
import { createNote } from "@/services/note-service";
import { useAppSettingsStore } from "@/store/app-settings-store";
import { useChatDraftStore } from "@/store/chat-draft-store";
import type { BookNote, HighlightColor } from "@/types/book";
import { isMobile } from "@/utils/mobile";
import { Overlayer } from "foliate-js/overlayer.js";
import { MessageSquarePlus, Quote } from "lucide-react";
import type React from "react";
import { useEffect } from "react";
import { FiCopy } from "react-icons/fi";
import { PiHighlighterFill } from "react-icons/pi";
import { RiDeleteBinLine } from "react-icons/ri";
import { toast } from "sonner";
import { useAnnotator } from "../../hooks/use-annotator";
import { useFoliateEvents } from "../../hooks/use-foliate-events";
import { useTextSelector } from "../../hooks/use-text-selector";
import { useReaderStore, useReaderStoreApi } from "../reader-provider";
import AnnotationPopup from "./annotation-popup";

const Annotator: React.FC = () => {
  const { settings } = useAppSettingsStore();
  const store = useReaderStoreApi();

  const bookId = useReaderStore((state) => state.bookId)!;
  const view = useReaderStore((state) => state.view);
  const progress = useReaderStore((state) => state.progress);
  const config = useReaderStore((state) => state.config);
  const globalViewSettings = settings.globalViewSettings;

  // 使用 use-annotator hook
  const {
    selection,
    setSelection,
    showAnnotPopup,
    trianglePosition,
    annotPopupPosition,
    highlightOptionsVisible,
    selectedStyle,
    setSelectedStyle,
    selectedColor,
    setSelectedColor,
    annotPopupWidth,
    annotPopupHeight,
    commentOpen,
    commentDraft,
    setCommentDraft,
    handleDismissPopup,
    handleDismissPopupAndSelection,
    handleCopy,
    handleHighlight,
    handleQuoteToChat,
    handleToggleComment,
    handleSaveComment,
    handleDeleteAnnotation,
  } = useAnnotator({ bookId });

  const { handleScroll, handleMouseUp, handleShowPopup } = useTextSelector(bookId, setSelection, handleDismissPopup);

  const onLoad = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    const { doc, index } = detail;

    view?.renderer?.addEventListener("scroll", handleScroll);

    if (detail.doc) {
      detail.doc.addEventListener("mouseup", () => {
        handleMouseUp(doc, index);
      });
      if (isMobile) {
        let touchTimer: number | null = null;
        detail.doc.addEventListener("touchend", () => {
          if (touchTimer) window.clearTimeout(touchTimer);
          touchTimer = window.setTimeout(() => handleMouseUp(doc, index), 140);
        });
      }
    }
  };

  const onDrawAnnotation = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    const { draw, annotation, doc, range } = detail;
    const { style, color } = annotation as BookNote;
    const hexColor = color ? HIGHLIGHT_COLOR_HEX[color] : color;
    if (style === "highlight") {
      draw(Overlayer.highlight, { color: hexColor });
    } else if (["underline", "squiggly"].includes(style as string)) {
      const { defaultView } = doc;
      const node = range.startContainer;
      const el = node.nodeType === 1 ? node : node.parentElement;
      const { writingMode, lineHeight, fontSize } = defaultView.getComputedStyle(el);
      const lineHeightValue =
        Number.parseFloat(lineHeight) || globalViewSettings?.lineHeight! * globalViewSettings?.defaultFontSize!;
      const fontSizeValue = Number.parseFloat(fontSize) || globalViewSettings?.defaultFontSize;
      const strokeWidth = 2;
      const padding = globalViewSettings?.vertical ? (lineHeightValue - fontSizeValue! - strokeWidth) / 2 : strokeWidth;
      draw(Overlayer[style as keyof typeof Overlayer], { writingMode, color: hexColor, padding });
    }
  };

  const onShowAnnotation = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    const { value: cfi, index, range } = detail;
    const currentConfig = store.getState().config;

    const { booknotes = [] } = currentConfig!;
    const annotations = booknotes.filter((booknote) => booknote.type === "annotation" && !booknote.deletedAt);
    const annotation = annotations.find((annotation) => annotation.cfi === cfi);

    if (!annotation) return;

    const newSelection = { key: bookId, annotated: true, text: annotation.text ?? "", range, index };

    setSelectedStyle(annotation.style!);
    setSelectedColor(annotation.color!);
    setSelection(newSelection);
  };

  useFoliateEvents(view, { onLoad, onDrawAnnotation, onShowAnnotation });

  // 同步 popup 显示状态到 text selector
  // biome-ignore lint/correctness/useExhaustiveDependencies: <explanation>
  useEffect(() => {
    handleShowPopup(showAnnotPopup);
  }, [showAnnotPopup]);

  const selectionAnnotated = selection?.annotated;
  const buttons = [
    { label: "复制", Icon: FiCopy, onClick: handleCopy },
    { label: "Ask AI", Icon: Quote, onClick: handleQuoteToChat },
    {
      label: undefined,
      Icon: selectionAnnotated ? RiDeleteBinLine : PiHighlighterFill,
      onClick: handleHighlight,
    },
    // 评论（标注-笔记二合一，落 book_notes.note）：仅"已有标注"回显态开放，新建选区不设独立评论按钮；
    // 竖排模式下弹窗为窄列，不开放内嵌输入
    ...(selectionAnnotated && !globalViewSettings?.vertical
      ? [{ label: undefined as string | undefined, Icon: MessageSquarePlus, onClick: handleToggleComment }]
      : []),
  ];

  if (isMobile) {
    const gridRect = document.getElementById(`gridcell-${bookId}`)?.getBoundingClientRect();
    const cfi = selection && view ? view.getCFI(selection.index, selection.range) : null;
    const existingAnnot = cfi
      ? (config?.booknotes ?? []).find((item) => item.cfi === cfi && item.type === "annotation" && !item.deletedAt)
      : undefined;
    const pillX =
      trianglePosition && gridRect
        ? gridRect.left + trianglePosition.point.x
        : annotPopupPosition && gridRect
          ? gridRect.left + annotPopupPosition.point.x + 120
          : window.innerWidth / 2;
    const pillY =
      trianglePosition && gridRect
        ? gridRect.top + trianglePosition.point.y
        : annotPopupPosition && gridRect
          ? gridRect.top + annotPopupPosition.point.y
          : window.innerHeight * 0.4;

    const handleMobileColorSelect = (color: HighlightColor) => {
      void handleHighlight(true, color);
    };

    const handleMobileQuote = () => {
      if (!selection?.text) return;
      const result = useChatDraftStore.getState().addReferenceWithDraft(`reader:${bookId}`, selection.text);
      handleDismissPopupAndSelection();
      if (!result) return;
      toast.success(`已加入 ⟦引用${result.markerNum}⟧（可继续选下一段）`, {
        action: {
          label: "去提问",
          onClick: () => window.dispatchEvent(new CustomEvent("mobile-open-ai-panel", { detail: { bookId } })),
        },
      });
    };

    const handleMobileQuickNote = () => {
      if (!selection?.text) return;
      void createNote({
        bookId,
        title: "",
        content: `> ${selection.text}\n\n`,
        locationTag: progress?.sectionLabel ?? null,
        locationCfi: view?.getCFI(selection.index, selection.range) ?? null,
      })
        .then(() => {
          toast.success("已记入本书笔记");
          handleDismissPopupAndSelection();
        })
        .catch(() => toast.error("写入笔记失败"));
    };

    return (
      <div>
        {showAnnotPopup && selection && !selection.annotated ? (
          <MobileSelectionPill
            x={pillX}
            y={pillY}
            onSelectColor={handleMobileColorSelect}
            onCopy={() => {
              if (selection.text) navigator.clipboard?.writeText(selection.text);
              toast.success("已复制");
              handleDismissPopupAndSelection();
            }}
            onQuote={handleMobileQuote}
            onNote={handleMobileQuickNote}
            onClose={handleDismissPopupAndSelection}
          />
        ) : null}
        <MobileHighlightSheet
          open={Boolean(showAnnotPopup && selection?.annotated)}
          quote={existingAnnot?.text ?? selection?.text ?? ""}
          color={(existingAnnot?.color ?? selectedColor ?? "yellow") as HighlightColor}
          note={existingAnnot?.note ?? ""}
          onChangeColor={(color) => {
            void handleHighlight(true, color);
          }}
          onSaveNote={(note) => {
            void handleSaveComment(note);
          }}
          onDelete={() => {
            void handleDeleteAnnotation();
          }}
          onClose={handleDismissPopupAndSelection}
        />
      </div>
    );
  }

  return (
    <div>
      {showAnnotPopup && trianglePosition && annotPopupPosition && (
        <AnnotationPopup
          dir={globalViewSettings?.rtl ? "rtl" : "ltr"}
          isVertical={globalViewSettings?.vertical ?? false}
          buttons={buttons}
          position={annotPopupPosition}
          trianglePosition={trianglePosition}
          highlightOptionsVisible={highlightOptionsVisible}
          selectedStyle={selectedStyle}
          selectedColor={selectedColor}
          popupWidth={annotPopupWidth}
          popupHeight={annotPopupHeight}
          onHighlight={handleHighlight}
          commentOpen={commentOpen}
          commentDraft={commentDraft}
          onCommentDraftChange={setCommentDraft}
          onSaveComment={handleSaveComment}
          onToggleComment={handleToggleComment}
        />
      )}
    </div>
  );
};

export default Annotator;
