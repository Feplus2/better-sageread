import { useLayoutEffect, useRef, useState } from "react";

function textRanges(host: HTMLElement, edgeCharacters: number, waterCharacters: number) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    nodes.push(current as Text);
    current = walker.nextNode();
  }
  const total = nodes.reduce((sum, node) => sum + node.data.length, 0);
  const makeRange = (from: number, to: number) => {
    const range = document.createRange();
    let cursor = 0;
    let started = false;
    for (const node of nodes) {
      const end = cursor + node.data.length;
      if (!started && from <= end) {
        range.setStart(node, Math.max(0, from - cursor));
        started = true;
      }
      if (started && to <= end) {
        range.setEnd(node, Math.max(0, to - cursor));
        return range;
      }
      cursor = end;
    }
    return null;
  };
  return {
    edge: makeRange(Math.max(0, total - edgeCharacters), total),
    water: makeRange(Math.max(0, total - waterCharacters), total),
  };
}

export function useMobileMistWater(text: string, streaming: boolean) {
  const [display, setDisplay] = useState(text);
  const wrapRef = useRef<HTMLDivElement>(null);
  const displayRef = useRef(text);
  displayRef.current = display;
  const frameRef = useRef(0);
  const positionRef = useRef(text.length);
  const waterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!streaming || reduceMotion) {
      setDisplay(text);
      positionRef.current = text.length;
      return;
    }
    if (!text.startsWith(displayRef.current)) {
      positionRef.current = 0;
      setDisplay("");
    }
    let previous = performance.now();
    let lastCommit = 0;
    const tick = (now: number) => {
      const delta = Math.min(100, now - previous);
      previous = now;
      const current = positionRef.current;
      positionRef.current = current + (text.length - current) * (1 - Math.exp(-delta / 120));
      if (text.length - positionRef.current < 0.5) positionRef.current = text.length;
      if (now - lastCommit >= 33) {
        setDisplay(text.slice(0, Math.floor(positionRef.current)));
        lastCommit = now;
      }
      if (positionRef.current < text.length) frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameRef.current);
  }, [text, streaming]);

  useLayoutEffect(() => {
    const host = wrapRef.current;
    if (
      !host ||
      !display ||
      !streaming ||
      typeof CSS === "undefined" ||
      !CSS.highlights ||
      typeof Highlight === "undefined"
    )
      return;
    const ranges = textRanges(host, 10, 32);
    const mist = new Highlight();
    const water = new Highlight();
    if (ranges.edge) mist.add(ranges.edge);
    if (ranges.water) water.add(ranges.water);
    CSS.highlights.set("mobile-mist-edge", mist);
    CSS.highlights.set("mobile-water-trail", water);
    if (waterTimerRef.current) clearTimeout(waterTimerRef.current);
    waterTimerRef.current = setTimeout(() => {
      CSS.highlights.delete("mobile-water-trail");
    }, 1600);
    return () => {
      CSS.highlights.delete("mobile-mist-edge");
      CSS.highlights.delete("mobile-water-trail");
      if (waterTimerRef.current) clearTimeout(waterTimerRef.current);
    };
  }, [display, streaming]);

  return { display, wrapRef };
}

export default function MobileMistWater({ text, streaming }: { text: string; streaming: boolean }) {
  const { display, wrapRef } = useMobileMistWater(text, streaming);
  return (
    <div ref={wrapRef} className="m-mist-water">
      {display}
    </div>
  );
}
