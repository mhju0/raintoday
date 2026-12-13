import { createHash } from "node:crypto";
import { isInsideServiceArea } from "./locationServiceArea.ts";

/** One validated forecast target inside the South Korea launch area. */
export interface ForecastLocation {
  name: string;
  latitude: number;
  longitude: number;
  countryCode: "KR";
  timezone: "Asia/Seoul";
  kmaGrid: { nx: number; ny: number };
}

export interface ForecastLocationInput {
  name: string;
  latitude: number;
  longitude: number;
}

const KMA_GRID = {
  earthRadiusKm: 6371.00877,
  spacingKm: 5,
  standardParallel1: 30,
  standardParallel2: 60,
  originLongitude: 126,
  originLatitude: 38,
  originX: 43,
  originY: 136,
} as const;

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Convert WGS84 coordinates to the KMA 5 km Lambert forecast grid. */
export function locationToKmaGrid(latitude: number, longitude: number): { nx: number; ny: number } {
  const re = KMA_GRID.earthRadiusKm / KMA_GRID.spacingKm;
  const slat1 = radians(KMA_GRID.standardParallel1);
  const slat2 = radians(KMA_GRID.standardParallel2);
  const olon = radians(KMA_GRID.originLongitude);
  const olat = radians(KMA_GRID.originLatitude);

  const sn =
    Math.log(Math.cos(slat1) / Math.cos(slat2)) /
    Math.log(Math.tan(Math.PI * 0.25 + slat2 * 0.5) / Math.tan(Math.PI * 0.25 + slat1 * 0.5));
  const sf =
    (Math.cos(slat1) * Math.pow(Math.tan(Math.PI * 0.25 + slat1 * 0.5), sn)) / sn;
  const ro = (re * sf) / Math.pow(Math.tan(Math.PI * 0.25 + olat * 0.5), sn);
  const ra = (re * sf) / Math.pow(Math.tan(Math.PI * 0.25 + radians(latitude) * 0.5), sn);

  let theta = radians(longitude) - olon;
  if (theta > Math.PI) theta -= 2 * Math.PI;
  if (theta < -Math.PI) theta += 2 * Math.PI;
  theta *= sn;

  return {
    nx: Math.floor(ra * Math.sin(theta) + KMA_GRID.originX + 0.5),
    ny: Math.floor(ro - ra * Math.cos(theta) + KMA_GRID.originY + 0.5),
  };
}

/**
 * Stand-in name for a coordinate that arrived without one — a device fix. The
 * forecast route treats it as a request to resolve a real 시·구·동 name, so a
 * user can confirm the forecast belongs to where they are standing.
 */
export const DEVICE_LOCATION_PLACEHOLDER = "현재 위치";

/** Validate and normalize one coordinate target for the South Korea launch. */
export function createForecastLocation(input: ForecastLocationInput): ForecastLocation {
  if (!Number.isFinite(input.latitude) || !Number.isFinite(input.longitude)) {
    throw new TypeError("location coordinates must be finite");
  }
  if (!isInsideServiceArea(input.latitude, input.longitude)) {
    throw new RangeError("location must be within the South Korea service area");
  }

  return {
    name: input.name.trim() || DEVICE_LOCATION_PLACEHOLDER,
    latitude: input.latitude,
    longitude: input.longitude,
    countryCode: "KR",
    timezone: "Asia/Seoul",
    kmaGrid: locationToKmaGrid(input.latitude, input.longitude),
  };
}

/**
 * Decimal places of a coordinate sent to a forecast provider. Three places is a
 * cell of about 110 m by 90 m in Korea, far below any provider's model grid, so
 * the forecast is unchanged while the request no longer carries a device fix's
 * full precision. The same precision the device stores the last selection at.
 */
export const PROVIDER_COORDINATE_DECIMALS = 3;

function roundCoordinate(value: number): number {
  const scale = 10 ** PROVIDER_COORDINATE_DECIMALS;
  return Math.round(value * scale) / scale;
}

/**
 * The location a forecast provider is asked about: the validated location with
 * its latitude and longitude rounded. Validation, the KMA grid and the
 * observation-station match have already used the exact coordinate and are not
 * redone, so a fix near a grid line keeps its own KMA grid cell. The result is
 * never passed back through `createForecastLocation`: a rounded point may sit a
 * few tens of metres outside the service-area boundary it was validated inside.
 */
export function providerRequestLocation(location: ForecastLocation): ForecastLocation {
  return {
    ...location,
    latitude: roundCoordinate(location.latitude),
    longitude: roundCoordinate(location.longitude),
    kmaGrid: { ...location.kmaGrid },
  };
}

/**
 * Opaque provider-cache identity. It covers every location field a provider
 * request is built from — latitude, longitude and the KMA grid — so two
 * locations share a cached snapshot only when every provider would be sent the
 * same request. Raw coordinates never appear in the key.
 */
export function forecastLocationCacheKey(location: ForecastLocation): string {
  return locationDigest(`${location.latitude}:${location.longitude}:${location.kmaGrid.nx}:${location.kmaGrid.ny}`);
}

/** Only KMA uses a grid cell as its complete upstream location. */
export function kmaGridCacheKey({ kmaGrid }: ForecastLocation): string {
  return locationDigest(`grid:${kmaGrid.nx}:${kmaGrid.ny}`);
}

function locationDigest(value: string): string {
  const digest = createHash("sha256")
    .update(value)
    .digest("base64url")
    .slice(0, 22);
  return `kr:${digest}`;
}

export const DEFAULT_FORECAST_LOCATION = createForecastLocation({
  name: "서울",
  latitude: 37.5665,
  longitude: 126.978,
});
