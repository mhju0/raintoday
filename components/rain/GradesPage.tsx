"use client";

import { useRef } from "react";
import { useForecastSession } from "./ForecastSession";
import { GradesView } from "./GradesView";
import { useWaterScene } from "./RainShell";
import { ErrorScreen, LoadingScreen, NoPlaceScreen } from "./StateScreens";

function Booting() {
  const strip = useRef<HTMLDivElement>(null);
  useWaterScene({ mode: "strip", percent: 20, demo: false }, strip);
  return (
    <div className="strip" ref={strip}>
      <div className="wrap g-head">
        <div className="g-in">
          <h1>성적표</h1>
          <p className="desc">예보를 가까운 관측소에서 잰 실제 비와 맞춰 보는 곳이에요.</p>
        </div>
      </div>
    </div>
  );
}

export function GradesPage() {
  const { session } = useForecastSession();
  if (session.kind === "boot") return <Booting />;
  if (session.kind === "loading") return <LoadingScreen label={session.label} />;
  if (session.kind === "error") return <ErrorScreen error={session.error} canRetry={session.retry !== null} />;
  if (session.kind === "idle") return <NoPlaceScreen page="grades" />;
  return <GradesView forecast={session.forecast} location={session.location} />;
}
