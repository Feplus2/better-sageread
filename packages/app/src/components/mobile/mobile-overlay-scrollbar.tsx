import { type RefObject, useEffect, useRef } from "react";

export default function MobileOverlayScrollbar({
  scrollerRef,
}: {
  scrollerRef: RefObject<HTMLElement | null>;
}) {
  const trackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const track = trackRef.current;
    if (!scroller || !track) return;
    const thumb = track.firstElementChild as HTMLElement | null;
    if (!thumb) return;

    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let frame = 0;
    const update = (show: boolean) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const scrollHeight = scroller.scrollHeight;
        const clientHeight = scroller.clientHeight;
        if (scrollHeight <= clientHeight + 4) {
          track.classList.remove("is-visible");
          return;
        }
        const trackHeight = Math.max(36, clientHeight - 12);
        track.style.top = `${scroller.offsetTop + 6}px`;
        track.style.bottom = "auto";
        track.style.height = `${trackHeight}px`;
        const thumbHeight = Math.max(24, (clientHeight / scrollHeight) * trackHeight);
        const maxScroll = Math.max(1, scrollHeight - clientHeight);
        const thumbTop = (scroller.scrollTop / maxScroll) * (trackHeight - thumbHeight);
        thumb.style.height = `${Math.round(thumbHeight)}px`;
        thumb.style.transform = `translateY(${Math.round(thumbTop)}px)`;
        if (show) {
          track.classList.add("is-visible");
          if (hideTimer) clearTimeout(hideTimer);
          hideTimer = setTimeout(() => track.classList.remove("is-visible"), 650);
        }
      });
    };
    const onScroll = () => update(true);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const resizeObserver = new ResizeObserver(() => update(false));
    resizeObserver.observe(scroller);
    if (scroller.firstElementChild) resizeObserver.observe(scroller.firstElementChild);
    const mutationObserver = new MutationObserver(() => update(false));
    mutationObserver.observe(scroller, { childList: true, subtree: true });
    update(false);
    return () => {
      cancelAnimationFrame(frame);
      if (hideTimer) clearTimeout(hideTimer);
      scroller.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [scrollerRef]);

  return (
    <div ref={trackRef} className="overlay-scrollbar" aria-hidden="true">
      <div className="overlay-scrollbar-thumb" />
    </div>
  );
}
