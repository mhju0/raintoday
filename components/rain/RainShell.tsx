"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode, type RefObject } from "react";
import { placeQuery } from "@/lib/ui/place";
import { ForecastSessionProvider, useForecastSession } from "./ForecastSession";
import type { WaterScene } from "./WaterCanvas";

// Client-only: the engine touches WebGL, and the CSS gradient is the fallback until it draws.
const WaterCanvas = dynamic(() => import("./WaterCanvas"), { ssr: false });

const SceneContext = createContext<(scene: WaterScene) => void>(() => {});

/**
 * Tell the shell what the water should do for this page, and optionally which
 * element the water strip must reach down to.
 */
export function useWaterScene(scene: WaterScene, strip?: RefObject<HTMLElement | null>) {
  const setScene = useContext(SceneContext);
  const { mode, percent, demo } = scene;
  useEffect(() => {
    setScene({ mode, percent, demo });
  }, [setScene, mode, percent, demo]);
  useEffect(() => {
    const element = strip?.current;
    if (!element || mode !== "strip" || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const set = () => root.style.setProperty("--wh", `${Math.round(element.getBoundingClientRect().bottom + window.scrollY)}px`);
    set();
    const observer = new ResizeObserver(set);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--wh");
    };
  }, [strip, mode]);
}

function Header() {
  const pathname = usePathname();
  const { session } = useForecastSession();
  const query = placeQuery(session.kind === "ready" ? session.location : null);
  return (
    <header className="top">
      <Link className="brand" href="/">오늘비</Link>
      <nav aria-label="주요 메뉴">
        <Link href={`/${query}`} aria-current={pathname === "/" ? "page" : undefined}>예보</Link>
        <Link href={`/grades${query}`} aria-current={pathname === "/grades" ? "page" : undefined}>성적표</Link>
      </nav>
    </header>
  );
}

function Announcer() {
  const { session } = useForecastSession();
  const text =
    session.kind === "loading"
      ? `${session.label}의 예보를 불러오는 중이에요.`
      : session.kind === "ready"
        ? `${session.forecast.locationName}의 예보를 보여드려요.`
        : session.kind === "error"
          ? "예보를 불러오지 못했어요."
          : "";
  return <p className="sr" role="status" aria-live="polite" aria-atomic="true">{text}</p>;
}

/** Moves focus to the page's own heading when a view arrives, so a keyboard reader lands on the news. */
function FocusOnArrival() {
  const { session } = useForecastSession();
  const pathname = usePathname();
  useEffect(() => {
    const id =
      session.kind === "loading" ? "forecast-cancel"
      : session.kind === "error" ? "forecast-error"
      : session.kind === "ready" ? (pathname === "/grades" ? "grades-heading" : "forecast-heading")
      : null;
    if (id) document.getElementById(id)?.focus({ preventScroll: true });
  }, [session.kind, pathname]);
  return null;
}

export function RainShell({ children }: { children: ReactNode }) {
  const [scene, setScene] = useState<WaterScene>({ mode: "full", percent: null, demo: true });
  return (
    <ForecastSessionProvider>
      <SceneContext value={setScene}>
        <div className="app" data-mode={scene.mode}>
          <div className="water" aria-hidden="true">
            <WaterCanvas scene={scene} />
          </div>
          <Header />
          <Announcer />
          <FocusOnArrival />
          <main id="main">{children}</main>
        </div>
      </SceneContext>
    </ForecastSessionProvider>
  );
}
