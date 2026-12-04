/**
 * Where the forecast is for: the address, the remembered place and the order
 * they win in. A shared link names a place with `?lat=&lon=&name=&area=`; that
 * format predates 3.0 and must keep working.
 */
import type { ForecastLocationSelection } from "../locationPrecision.ts";

export interface ChosenForecastLocation {
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number | null;
  selection: ForecastLocationSelection;
}

export const STORED_LOCATION_KEY = "raintoday.last-location.v1";
/** Pre-rename key. Read once so a returning visitor keeps their place. */
export const LEGACY_LOCATION_KEY = "seoulsky.last-location.v1";
/** What the server returns when a device coordinate could not be named. */
export const DEVICE_PLACEHOLDER_NAME = "현재 위치";

/** Device fixes stay out of shared URLs; only searched administrative areas belong here. */
export function shareableSearch(input: ChosenForecastLocation): string | null {
  if (input.selection.kind !== "area") return null;
  const params = new URLSearchParams({
    lat: input.latitude.toFixed(5),
    lon: input.longitude.toFixed(5),
    name: input.name,
    area: input.selection.areaKind === "legal-area" ? "b" : "h",
  });
  return `?${params}`;
}

export function locationFromSearch(search: string): ChosenForecastLocation | null {
  const params = new URLSearchParams(search);
  const rawLat = params.get("lat");
  const rawLon = params.get("lon");
  const name = params.get("name")?.trim();
  const area = params.get("area");
  if (["lat", "lon", "name", "area"].some((key) => params.getAll(key).length > 1)) return null;
  if (area !== null && area !== "b" && area !== "h") return null;
  // Absent coordinates bail before Number(), which turns null and "" into 0 and
  // would send a link stripped by a chat client to the Gulf of Guinea.
  if (!rawLat?.trim() || !rawLon?.trim()) return null;
  const latitude = Number(rawLat);
  const longitude = Number(rawLon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  // Coarse Korea bounding box; the server still checks the real service area.
  if (latitude < 32 || latitude > 39.5 || longitude < 124 || longitude > 132) return null;
  if (!name || name.length > 80) return null;
  return {
    name,
    latitude,
    longitude,
    elevationM: null,
    selection: { kind: "area", areaKind: area === "b" ? "legal-area" : "administrative-area" },
  };
}

export function parseStoredLocation(raw: string | null): ChosenForecastLocation | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChosenForecastLocation>;
    if (
      typeof parsed.name !== "string" ||
      typeof parsed.latitude !== "number" ||
      typeof parsed.longitude !== "number" ||
      !Number.isFinite(parsed.latitude) ||
      !Number.isFinite(parsed.longitude) ||
      !parsed.selection
    ) {
      return null;
    }
    return {
      name: parsed.name,
      latitude: parsed.latitude,
      longitude: parsed.longitude,
      elevationM: typeof parsed.elevationM === "number" ? parsed.elevationM : null,
      selection: parsed.selection,
    };
  } catch {
    return null;
  }
}

export function readStoredLocation(): ChosenForecastLocation | null {
  try {
    return parseStoredLocation(
      window.localStorage.getItem(STORED_LOCATION_KEY) ?? window.localStorage.getItem(LEGACY_LOCATION_KEY),
    );
  } catch {
    // Private-mode storage throws on read; a first run is the right fallback.
    return null;
  }
}

/**
 * Persist no more precision than the forecast can use: three decimals is about
 * 110 m, far finer than the 5 km grid, so what sits on disk no longer points at
 * a front door.
 */
export function coarsenForStorage(input: ChosenForecastLocation): ChosenForecastLocation {
  const round = (value: number): number => Math.round(value * 1_000) / 1_000;
  return { ...input, latitude: round(input.latitude), longitude: round(input.longitude) };
}

export function writeStoredLocation(input: ChosenForecastLocation): void {
  try {
    window.localStorage.setItem(STORED_LOCATION_KEY, JSON.stringify(coarsenForStorage(input)));
  } catch {
    // Persistence is a convenience; losing it must not break the forecast.
  }
}

export function clearStoredLocation(): void {
  try {
    window.localStorage.removeItem(STORED_LOCATION_KEY);
    window.localStorage.removeItem(LEGACY_LOCATION_KEY);
  } catch {
    // The next visit simply starts at the landing page.
  }
}

export type StartPlace =
  /** The address names a valid place. It always wins. */
  | { kind: "url"; location: ChosenForecastLocation }
  /** The address names a place that cannot be read. Show the landing page with a notice. */
  | { kind: "invalid-url" }
  /** The visitor asked for the landing page (`?choose=1`). */
  | { kind: "choose" }
  | { kind: "stored"; location: ChosenForecastLocation }
  | { kind: "none" };

/**
 * The one place the three sources are ranked: the address, then an explicit
 * request for the landing page, then the remembered place.
 */
export function resolveStartPlace(search: string, stored: ChosenForecastLocation | null): StartPlace {
  const params = new URLSearchParams(search);
  const named = ["lat", "lon", "name", "area"].some((key) => params.has(key));
  if (named) {
    const location = locationFromSearch(search);
    return location ? { kind: "url", location } : { kind: "invalid-url" };
  }
  if (params.get("choose") === "1") return { kind: "choose" };
  return stored ? { kind: "stored", location: stored } : { kind: "none" };
}

/** The query a page link carries so that a shared address still names the place. */
export function placeQuery(location: ChosenForecastLocation | null): string {
  return (location && shareableSearch(location)) ?? "";
}
