const kstParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

// Providers repeat the same timestamps across stations and grading blocks.
// Bound the cache to a little over one 30-day grading window. Only timestamps
// and calendar parts are shared, never forecasts or locations.
type KoreanHour = Readonly<{ date: string; hour: number }>;
const byTimestamp = new Map<number, KoreanHour>();

export function koreanDateAndHour(date: Date): KoreanHour {
  const timestamp = date.getTime();
  const cached = byTimestamp.get(timestamp);
  if (cached) return cached;
  const parts = Object.fromEntries(kstParts.formatToParts(date).map((part) => [part.type, part.value]));
  const result = Object.freeze({ date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) });
  if (byTimestamp.size >= 1024) byTimestamp.clear();
  byTimestamp.set(timestamp, result);
  return result;
}
