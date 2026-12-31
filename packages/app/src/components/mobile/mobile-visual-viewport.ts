import { useEffect, useState } from "react";

type ViewportState = {
  height: number | null;
  offsetTop: number;
  keyboardInset: number;
};

export function useMobileVisualViewport(): ViewportState {
  const [state, setState] = useState<ViewportState>({ height: null, offsetTop: 0, keyboardInset: 0 });

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      setState({
        height: viewport.height,
        offsetTop: viewport.offsetTop,
        keyboardInset: Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop),
      });
    };
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    update();
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);

  return state;
}
