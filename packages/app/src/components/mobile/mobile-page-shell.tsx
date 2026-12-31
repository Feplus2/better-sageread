import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import { ChevronLeft } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useNavigate } from "react-router";

export default function MobilePageShell({
  title,
  leftAction,
  action,
  children,
  onBack,
  contentClassName = "",
}: {
  title: string;
  leftAction?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  onBack?: () => void;
  contentClassName?: string;
}) {
  const navigate = useNavigate();
  const scrollRef = useRef<HTMLDivElement>(null);
  const goBack = () => {
    if (onBack) onBack();
    else if (window.__androidBack) void window.__androidBack();
    else navigate("/");
  };
  return (
    <div className="m-page-shell">
      <header className="m-subpage-top">
        {leftAction ?? (
          <button type="button" className="m-reader-icon" onClick={goBack} aria-label="返回">
            <ChevronLeft size={22} />
          </button>
        )}
        <div className="m-subpage-title">{title}</div>
        <div className="m-subpage-action">{action}</div>
      </header>
      <div ref={scrollRef} className={`m-page-scroll ${contentClassName}`}>
        {children}
      </div>
      <MobileOverlayScrollbar scrollerRef={scrollRef} />
    </div>
  );
}
