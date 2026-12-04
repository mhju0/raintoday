"use client";

import { useEffect, useRef } from "react";
import { createWater, LOOKS } from "./waterEngine";

export interface WaterScene {
  /** `full`: the landing page, lively and touchable. `strip`: the calmer water behind the forecast and the 성적표. */
  mode: "full" | "strip";
  /** Chance of rain that sets the rain rate; null means "calm, no data". */
  percent: number | null;
  /** The scripted rhythm for a visitor with no place yet. */
  demo: boolean;
}

/**
 * Loaded client-only. Pauses when the tab is hidden or the canvas is offscreen,
 * draws one still frame under reduced motion, and leaves the CSS gradient
 * behind it as the fallback when WebGL is missing.
 */
export default function WaterCanvas({ scene }: { scene: WaterScene }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef(scene);
  const applyRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    sceneRef.current = scene;
    applyRef.current?.();
  }, [scene]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const water = createWater(canvas);
    if (!water) {
      // No WebGL: the CSS gradient behind the canvas is the water.
      canvas.dataset.water = "off";
      return;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    let visible = true;

    const apply = () => {
      const current = sceneRef.current;
      water.setDark(dark.matches);
      water.look(LOOKS[current.mode === "full" ? "landing" : "strip"][dark.matches ? "dark" : "light"]);
      water.demo(current.demo);
      const percent = current.percent ?? (current.demo ? 45 : 15);
      if (reduce.matches) {
        water.still(percent);
        canvas.dataset.water = "still";
        return;
      }
      water.setPercent(percent);
      if (visible && !document.hidden) {
        water.start(percent);
        canvas.dataset.water = "running";
      } else {
        water.stop();
        canvas.dataset.water = "paused";
      }
    };
    applyRef.current = apply;

    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      apply();
    });
    observer.observe(canvas);
    const resizer = new ResizeObserver(() => {
      if (reduce.matches) water.redraw();
    });
    resizer.observe(canvas);
    document.addEventListener("visibilitychange", apply);
    reduce.addEventListener("change", apply);
    dark.addEventListener("change", apply);
    const onMove = (event: PointerEvent) => {
      if (sceneRef.current.mode !== "full") return;
      if (event.pointerType !== "touch" || event.buttons) water.wake(event.clientX, event.clientY, false);
    };
    const onDown = (event: PointerEvent) => {
      if (sceneRef.current.mode !== "full") return;
      if (!(event.target as Element).closest("button,a,input,li")) water.wake(event.clientX, event.clientY, true);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown);
    apply();
    return () => {
      applyRef.current = null;
      observer.disconnect();
      resizer.disconnect();
      document.removeEventListener("visibilitychange", apply);
      reduce.removeEventListener("change", apply);
      dark.removeEventListener("change", apply);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      water.dispose();
    };
  }, []);

  return <canvas ref={canvasRef} />;
}
