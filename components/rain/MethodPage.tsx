"use client";

import { useForecastSession } from "./ForecastSession";
import { MethodView } from "./MethodView";
import { ErrorScreen, LoadingScreen } from "./StateScreens";

/**
 * 채점 방식 for the place the session already holds. A direct visit resolves the
 * place the same way the 성적표 does (address, then the remembered place); with
 * none, it still explains the method, without counts.
 */
export function MethodPage() {
  const { session } = useForecastSession();
  if (session.kind === "loading") return <LoadingScreen label={session.label} />;
  if (session.kind === "error") return <ErrorScreen error={session.error} canRetry={session.retry !== null} />;
  if (session.kind === "ready") return <MethodView forecast={session.forecast} location={session.location} />;
  // Before the session has read the address, say nothing about the counts yet.
  return <MethodView forecast={null} location={null} booting={session.kind === "boot"} />;
}
