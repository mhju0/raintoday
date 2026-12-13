/**
 * `YYYY-MM-DDTHH:mm` on the Korean wall clock (UTC+9, no daylight saving) for an epoch.
 *
 * Kept free of imports on purpose: client components use it, and anything this
 * module pulled in would ship to the browser (see lib/clientImports.test.ts).
 */
export function kstStamp(at: number): string {
  return new Date(at + 9 * 3_600_000).toISOString().slice(0, 16);
}
