export default function MobileSageLoader({
  label,
  vertical = false,
  compact = false,
  animating = true,
}: {
  label?: string;
  vertical?: boolean;
  compact?: boolean;
  animating?: boolean;
}) {
  return (
    <span
      className={`sage-loader${vertical ? " is-vertical" : ""}${compact ? " is-compact" : ""}${animating ? " is-animating" : ""}`}
      role={label ? "status" : undefined}
    >
      <svg
        className="ptr-book"
        viewBox="0 0 28 22"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path className="ptr-wing-l" d="M14 17C11 15 6.5 14.5 3 15.5V5.5C6.5 4.5 11 5 14 7" />
        <path className="ptr-wing-r" d="M14 17C17 15 21.5 14.5 25 15.5V5.5C21.5 4.5 17 5 14 7" />
        <path className="ptr-page" d="M14 17V6.5C16.5 4.5 19.5 4 21.5 4.2" />
        <line x1="14" y1="7" x2="14" y2="17" />
      </svg>
      {label ? <span className="ptr-label">{label}</span> : null}
    </span>
  );
}
