import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import { registerMobileBackHandler } from "@/utils/android-back";
import { useCallback, useEffect, useRef, useState } from "react";

export function useMobileBatchSelection() {
  const [active, setActive] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressedRef = useRef(false);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);

  const clear = useCallback(() => {
    setActive(false);
    setSelectedIds(new Set());
    longPressedRef.current = false;
  }, []);

  const start = useCallback((id: string) => {
    setActive(true);
    setSelectedIds(new Set([id]));
  }, []);

  const toggle = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    return registerMobileBackHandler(MOBILE_BACK_PRIORITY.SELECTION, () => {
      clear();
      return true;
    });
  }, [active, clear]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const bindItem = useCallback(
    (id: string, open: () => void) => ({
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        if (event.button && event.button !== 0) return;
        longPressedRef.current = false;
        startPointRef.current = { x: event.clientX, y: event.clientY };
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          longPressedRef.current = true;
          start(id);
        }, 430);
      },
      onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
        const startPt = startPointRef.current;
        if (!startPt || !timerRef.current) return;
        if (Math.hypot(event.clientX - startPt.x, event.clientY - startPt.y) > 8) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
          startPointRef.current = null;
        }
      },
      onPointerUp: () => {
        startPointRef.current = null;
        if (timerRef.current) clearTimeout(timerRef.current);
      },
      onPointerCancel: () => {
        startPointRef.current = null;
        if (timerRef.current) clearTimeout(timerRef.current);
      },
      onPointerLeave: () => {
        startPointRef.current = null;
        if (timerRef.current) clearTimeout(timerRef.current);
      },
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        event.preventDefault();
        if (active) toggle(id);
        else start(id);
      },
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        if (longPressedRef.current) {
          event.preventDefault();
          longPressedRef.current = false;
          return;
        }
        if (active) toggle(id);
        else open();
      },
    }),
    [active, start, toggle],
  );

  const selectAll = useCallback((ids: string[]) => setSelectedIds(new Set(ids)), []);
  const toggleSelectAll = useCallback((ids: string[]) => {
    setSelectedIds((current) => {
      if (ids.length > 0 && ids.every((id) => current.has(id))) return new Set();
      return new Set(ids);
    });
  }, []);

  return { active, selectedIds, clear, toggle, selectAll, toggleSelectAll, bindItem };
}

export function MobileBatchBar({
  count,
  hasRemote = false,
  onClear,
  onDelete,
  onDownload,
  deleteLabel,
}: {
  count: number;
  hasRemote?: boolean;
  onClear?: () => void;
  onDelete: () => void;
  onDownload?: () => void;
  deleteLabel?: string;
}) {
  return (
    <div className="m-batch-bar">
      {onClear ? (
        <button type="button" className="m-batch-count" onClick={onClear}>
          已选 {count} 项
        </button>
      ) : (
        <span className="m-batch-count">已选 {count} 项</span>
      )}
      <div>
        {hasRemote && onDownload ? (
          <button type="button" onClick={onDownload} disabled={count === 0}>
            下载本地
          </button>
        ) : null}
        <button type="button" className="is-danger" onClick={onDelete} disabled={count === 0}>
          {deleteLabel ?? `移入回收站 (${count})`}
        </button>
      </div>
    </div>
  );
}
