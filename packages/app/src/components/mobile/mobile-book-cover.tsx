import type { BookWithStatusAndUrls } from "@/types/simple-book";
import { BookOpenText } from "lucide-react";
import { useState } from "react";

const COVER_COLORS = ["#43574f", "#313e5e", "#6e5b4d", "#594663", "#34556a"];

export default function MobileBookCover({
  book,
  size,
}: {
  book: BookWithStatusAndUrls;
  size: "hero" | "row" | "grid";
}) {
  const [broken, setBroken] = useState(false);
  const className = `book-cover is-${size}`;
  if (book.coverUrl && !broken) {
    return <img src={book.coverUrl} alt="" className={className} draggable={false} onError={() => setBroken(true)} />;
  }
  const hash = [...book.id].reduce((sum, character) => sum + character.charCodeAt(0), 0);
  return (
    <div
      className={`${className} is-placeholder`}
      style={
        {
          "--cover-bg": COVER_COLORS[hash % COVER_COLORS.length],
          "--cover-ink": "#ffffff",
          "--cover-accent": "rgba(255,255,255,0.36)",
        } as React.CSSProperties
      }
      aria-hidden="true"
    >
      <span className="cover-title">{book.title}</span>
      <span className="cover-author">{book.author || "未知作者"}</span>
      <BookOpenText className="cover-fallback-icon" size={18} />
    </div>
  );
}
