"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { LocalForecastView } from "@/lib/localForecastView";
import {
  readStoredLocation,
  resolveStartPlace,
  shareableSearch,
  writeStoredLocation,
  type ChosenForecastLocation,
} from "@/lib/ui/place";

export type SessionErrorKind = "out-of-area" | "busy" | "failed";

interface ForecastEntry {
  id: string;
  location: ChosenForecastLocation;
  forecast: LocalForecastView;
  receivedAt: number;
  stored: boolean;
}

interface ForecastIntent {
  location: ChosenForecastLocation;
  mode: "select" | "restore" | "refresh";
  entry?: ForecastEntry;
  stored?: boolean;
}

export type Session =
  | { kind: "boot" }
  | { kind: "idle" }
  | { kind: "loading"; label: string }
  | { kind: "ready"; forecast: LocalForecastView; location: ChosenForecastLocation; receivedAt: number }
  // `retry` is null when the same request can never succeed, so the page never
  // offers a button it cannot act on.
  | { kind: "error"; error: SessionErrorKind; retry: ForecastIntent | null };

export interface SessionApi {
  session: Session;
  /** A line about the address or an expired response, shown calmly on the page. */
  notice: string | null;
  /** The last refresh failed and the previous forecast is still on screen. */
  refreshFailed: boolean;
  /** A previous forecast can be returned to from the landing page or an error. */
  hasPrevious: boolean;
  now: number;
  choose(location: ChosenForecastLocation): void;
  refresh(): void;
  retry(): void;
  /** Go to the landing page to pick another place; the current forecast is kept for the way back. */
  showChooser(): void;
  /** Leave the landing page, a loading wait or an error for the previous forecast. */
  goBack(): void;
}

const SessionContext = createContext<SessionApi | null>(null);

export function useForecastSession(): SessionApi {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useForecastSession needs <ForecastSessionProvider>");
  return value;
}

// Retained in the same tab across Next navigation. History carries only an
// opaque id; the response and any device fix stay in memory.
const retainedForecasts = new Map<string, ForecastEntry>();
function rememberForecast(entry: ForecastEntry) {
  retainedForecasts.delete(entry.id);
  retainedForecasts.set(entry.id, entry);
  const oldest = retainedForecasts.keys().next().value;
  if (retainedForecasts.size > 8 && oldest !== undefined) retainedForecasts.delete(oldest);
}

type ForecastHistory =
  | { raintodayView: "chooser"; forecastReturn?: string }
  | { raintodayView: "forecast"; forecastEntry: string };

function writeForecastHistory(view: ForecastHistory, url: string, replace: boolean) {
  const state = { ...window.history.state };
  delete state.forecastEntry;
  delete state.forecastReturn;
  Object.assign(state, view);
  if (replace) window.history.replaceState(state, "", url);
  else window.history.pushState(state, "", url);
}

/** The server rejected the coordinate (400): the same request can never succeed. */
class OutOfServiceAreaError extends Error {}
/** 429: the site's own request limit. Worth retrying after a pause. */
class TooManyRequestsError extends Error {}

async function loadForecast(
  input: Pick<ChosenForecastLocation, "name" | "latitude" | "longitude" | "elevationM">,
  signal: AbortSignal,
): Promise<LocalForecastView> {
  const response = await fetch("/api/local-forecast", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    cache: "no-store",
    signal,
  });
  if (response.status === 400) throw new OutOfServiceAreaError();
  if (response.status === 429) throw new TooManyRequestsError();
  if (!response.ok) throw new Error("forecast request failed");
  return response.json() as Promise<LocalForecastView>;
}

const CLOCK_TICK_MS = 60_000;

function useClock(enabled: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const sync = () => {
      if (document.visibilityState !== "hidden") setNow(Date.now());
    };
    sync();
    const timer = window.setInterval(sync, CLOCK_TICK_MS);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pageshow", sync);
    };
  }, [enabled]);
  return now;
}

export function ForecastSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ kind: "boot" });
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [hasPrevious, setHasPrevious] = useState(false);
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const lastEntry = useRef<ForecastEntry | null>(null);
  const chooseRef = useRef<((intent: ForecastIntent) => void) | null>(null);
  const now = useClock(session.kind === "ready");
  const pathname = usePathname();

  // A link between pages (예보, 성적표, 채점 방식) is a Next navigation: its history
  // entry carries no forecast id, so Back would re-resolve the address and lose a
  // device fix, which the address never holds. Stamp the shown forecast onto it.
  useEffect(() => {
    const entry = lastEntry.current;
    if (session.kind !== "ready" || !entry) return;
    const state = window.history.state;
    if (state?.raintodayView) return;
    window.history.replaceState({ ...state, raintodayView: "forecast", forecastEntry: entry.id }, "", window.location.href);
  }, [pathname, session]);

  const cancelRequest = useCallback(() => {
    generation.current += 1;
    pending.current?.abort();
    pending.current = null;
  }, []);

  const enterChooser = useCallback(() => {
    cancelRequest();
    setNotice(null);
    setRefreshFailed(false);
    setHasPrevious(lastEntry.current !== null);
    setSession({ kind: "idle" });
  }, [cancelRequest]);

  // Handle the chooser link once Next commits its exact URL. Named places still win on Back.
  useEffect(() => {
    if (pathname === "/" && window.location.search === "?choose=1") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Synchronize the retained session with the committed browser route.
      enterChooser();
    }
  }, [pathname, enterChooser]);

  function showEntry(entry: ForecastEntry) {
    lastEntry.current = entry;
    setHasPrevious(true);
    setSession({ kind: "ready", forecast: entry.forecast, location: entry.location, receivedAt: entry.receivedAt });
  }

  const chooseLocation = async (intent: ForecastIntent) => {
    if (pending.current && intent.mode !== "restore") return;
    cancelRequest();
    const attempt = generation.current;
    const controller = new AbortController();
    pending.current = controller;
    setRefreshFailed(false);
    const { location: input, mode } = intent;
    setSession({ kind: "loading", label: input.name });
    try {
      const { name, latitude, longitude, elevationM } = input;
      const forecast = await loadForecast({ name, latitude, longitude, elevationM }, controller.signal);
      if (attempt !== generation.current || controller.signal.aborted) return;
      const entry: ForecastEntry = {
        id: intent.entry?.id ?? crypto.randomUUID(),
        forecast,
        receivedAt: Date.now(),
        location: input,
        stored: mode === "select" || intent.stored === true || intent.entry?.stored === true,
      };
      rememberForecast(entry);
      if (mode === "select") {
        // A picked place always leaves the landing page for the forecast page.
        const url = `/${shareableSearch(input) ?? ""}`;
        writeForecastHistory({ raintodayView: "forecast", forecastEntry: entry.id }, url, false);
        setNotice(null);
        writeStoredLocation(input);
      } else {
        writeForecastHistory({ raintodayView: "forecast", forecastEntry: entry.id }, window.location.href, true);
      }
      showEntry(entry);
    } catch (error) {
      if (attempt !== generation.current || controller.signal.aborted) return;
      if (mode === "refresh" && intent.entry && !(error instanceof OutOfServiceAreaError)) {
        showEntry(intent.entry);
        setRefreshFailed(true);
        return;
      }
      setSession({
        kind: "error",
        error: error instanceof OutOfServiceAreaError ? "out-of-area" : error instanceof TooManyRequestsError ? "busy" : "failed",
        retry: error instanceof OutOfServiceAreaError ? null : intent,
      });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };

  useEffect(() => {
    chooseRef.current = (intent) => void chooseLocation(intent);
  });

  useEffect(() => {
    function restore(initial: boolean) {
      cancelRequest();
      setRefreshFailed(false);
      // Reading the guide should never send a previously saved location.
      if (window.location.pathname === "/seoul") {
        setNotice(null);
        setSession({ kind: "idle" });
        return;
      }
      const history = window.history.state;
      const onChooser = history?.raintodayView === "chooser";
      const id = history?.raintodayView === "forecast" ? history.forecastEntry : undefined;
      const entry = typeof id === "string" ? retainedForecasts.get(id) : undefined;
      const start = resolveStartPlace(
        window.location.search,
        initial && !onChooser ? readStoredLocation() : null,
      );
      // The retained forecast is shown when the address agrees with it: no place
      // in the address (a device fix, or the bare page), or the same place.
      if (entry && !onChooser && (start.kind === "url" ? shareableSearch(entry.location) === shareableSearch(start.location) : start.kind !== "invalid-url")) {
        setNotice(null);
        showEntry(entry);
        return;
      }
      if (start.kind === "url") {
        setNotice(null);
        chooseRef.current?.({ location: start.location, mode: "restore" });
      } else if (start.kind === "stored") {
        setNotice(null);
        chooseRef.current?.({ location: start.location, mode: "restore", stored: true });
      } else {
        setNotice(start.kind === "invalid-url" ? "링크의 예보 위치를 확인할 수 없어요. 여기서 위치를 골라 주세요." : null);
        setHasPrevious(lastEntry.current !== null);
        setSession({ kind: "idle" });
      }
    }
    restore(true);
    const onPopState = () => restore(false);
    window.addEventListener("popstate", onPopState);
    return () => {
      cancelRequest();
      window.removeEventListener("popstate", onPopState);
    };
  }, [cancelRequest]);

  function showChooser() {
    const entry = lastEntry.current;
    writeForecastHistory({ raintodayView: "chooser", forecastReturn: entry?.id }, "/?choose=1", false);
    enterChooser();
  }

  function goBack() {
    cancelRequest();
    setRefreshFailed(false);
    const entry = lastEntry.current;
    const history = window.history.state;
    if (entry && history?.raintodayView === "chooser" && history.forecastReturn === entry.id && retainedForecasts.has(entry.id)) {
      window.history.back();
      return;
    }
    if (!entry) {
      setSession({ kind: "idle" });
      return;
    }
    writeForecastHistory(
      { raintodayView: "forecast", forecastEntry: entry.id },
      `/${shareableSearch(entry.location) ?? ""}`,
      true,
    );
    setNotice(null);
    showEntry(entry);
  }

  const api: SessionApi = {
    session,
    notice,
    refreshFailed,
    hasPrevious,
    now,
    choose(location) {
      void chooseLocation({ location, mode: "select" });
    },
    refresh() {
      if (session.kind !== "ready") return;
      const entry = lastEntry.current;
      if (!entry || entry.forecast !== session.forecast) return;
      void chooseLocation({ location: session.location, mode: "refresh", entry });
    },
    retry() {
      if (session.kind === "error" && session.retry) void chooseLocation(session.retry);
    },
    showChooser,
    goBack,
  };

  return <SessionContext value={api}>{children}</SessionContext>;
}
