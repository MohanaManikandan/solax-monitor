/** Line icons on a 24 × 24 grid, drawn in the design's stroke style. */

const SUN_RAYS = "M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4";
const CLOUD = "M7 18h10a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 7 9.5 4.25 4.25 0 0 0 7 18Z";
const CLOUD_BODY = "color-mix(in srgb, var(--board) 48%, var(--s1))";
const CLOUD_BACK = "color-mix(in srgb, var(--board) 22%, var(--s1))";
const CLOUD_HIGH = "M7 15h10a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 7 6.5 4.25 4.25 0 0 0 7 15Z";

export function weatherLabel(code: number | null): string {
  if (code === null) return "No forecast";
  if (code === 0 || code === 1) return "Clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "Rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "Snow";
  if (code >= 95) return "Thunderstorm";
  return "Cloudy";
}

/** The shapes of a weather icon, to sit inside an <svg> or a translated <g>. */
function weatherShapes(code: number | null, isDay: boolean | null): string {
  const night = isDay === false;
  const heavenly = night
    ? `<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5Z" stroke="var(--t2)" fill="var(--t2)" fill-opacity=".18"/>`
    : `<circle cx="12" cy="12" r="4" stroke="var(--solarT)" fill="var(--solar)" fill-opacity=".3"/><path d="${SUN_RAYS}" stroke="var(--solarT)"/>`;
  const smallHeaven = night
    ? `<path d="M11 3.2A5.5 5.5 0 1 0 17.6 10 4.4 4.4 0 0 1 11 3.2Z" stroke="var(--t2)" fill="var(--t2)" fill-opacity=".18"/>`
    : `<circle cx="8" cy="8" r="3.6" stroke="var(--solarT)" fill="var(--solar)" fill-opacity=".45"/><path d="M8 1.2v1.6M1.2 8h1.6M3.2 3.2l1.1 1.1M12.8 3.2l-1.1 1.1" stroke="var(--solarT)"/>`;
  const cloud = (path: string) => `<path d="${path}" stroke="var(--t1)" fill="${CLOUD_BODY}"/>`;
  if (code === null || code === 0 || code === 1) return heavenly;
  if (code === 2) return `${smallHeaven}<path d="M8.5 21.5h10.5a4.2 4.2 0 0 0 .5-8.37A6 6 0 0 0 8.3 12.4a4.55 4.55 0 0 0 .2 9.1Z" stroke="var(--t1)" fill="${CLOUD_BODY}" stroke-width="1.8"/>`;
  if (code === 45 || code === 48) return `${cloud(CLOUD_HIGH)}<path d="M5 18h14M8 21h8" stroke="var(--t2)"/>`;
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return `${cloud(CLOUD_HIGH)}<path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3" stroke="var(--board)"/>`;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return `${cloud(CLOUD_HIGH)}<path d="M8 18.5v.01M12 20v.01M16 18.5v.01M10 21.5v.01M14 21.5v.01" stroke="var(--t1)" stroke-width="2.4"/>`;
  if (code >= 95) return `${cloud(CLOUD_HIGH)}<path d="M12.5 15l-2.5 3.5h3l-1.5 3.5" stroke="var(--solarT)"/>`;
  // Overcast and anything else: two clouds, one behind the other, so a grey day still has some depth.
  if (code === 3) return `<g transform="translate(1 .6) scale(.9)"><path d="M11 12.5h7.5a3 3 0 0 0 .4-5.97A4.2 4.2 0 0 0 11 5.6a3.2 3.2 0 0 0 0 6.9Z" stroke="var(--t1)" stroke-opacity=".7" fill="${CLOUD_BACK}" transform="translate(2.4 -2.4)"/><g transform="translate(.4 1.2)">${cloud("M5 20.5h10.5a4.2 4.2 0 0 0 .5-8.37A6 6 0 0 0 4.8 11.4 4.55 4.55 0 0 0 5 20.5Z")}</g></g>`;
  return cloud(CLOUD);
}

/** A weather icon as its own <svg>. */
export function weatherIcon(code: number | null, isDay: boolean | null, size: number): string {
  return `<svg style="width:${size / 16}rem;height:${size / 16}rem" viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${weatherShapes(code, isDay)}</svg>`;
}

/** A weather icon placed inside a chart's <svg>, centred on (x, y). */
export function weatherIconAt(code: number | null, isDay: boolean | null, x: number, y: number, size: number): string {
  const scale = size / 24;
  return `<g transform="translate(${(x - size / 2).toFixed(1)} ${(y - size / 2).toFixed(1)}) scale(${scale.toFixed(3)})" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${weatherShapes(code, isDay)}</g>`;
}

const UI: Record<string, string> = {
  home: '<path d="M3 11l9-8 9 8M5 10v10h14V10"/>',
  month: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  year: '<path d="M5 20V12M12 20V5M19 20v-5"/>',
  savings: '<circle cx="12" cy="12" r="9"/><path d="M8.5 7.5h7M8.5 11h7M9 7.5c3.6 0 4.6 2.2 4.6 3.5 0 2-2 3.5-4.6 3.5l5.2 3.5"/>',
  readings: '<rect x="4" y="3.5" width="16" height="17" rx="3"/><path d="M8 8h8M8 12.5h2M12 12.5h2M16 12.5h0M8 16.5h2M12 16.5h2"/>',
  health: '<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  co2: '<path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15M5 19l8-8"/>',
  treeyears: '<path d="M12 3 6.5 10.5h3L5 16.5h14l-4.5-6h3L12 3ZM12 16.5V21"/>',
  km: '<path d="M3.5 17h17v-5l-2-5.5a1.5 1.5 0 0 0-1.4-1H6.9a1.5 1.5 0 0 0-1.4 1L3.5 12v5ZM3.5 12h17M5.5 17v2.5M18.5 17v2.5"/><circle cx="7.5" cy="14.5" r=".7"/><circle cx="16.5" cy="14.5" r=".7"/>',
  alert: '<path d="M12 4l9 16H3L12 4zM12 10v4M12 17.5v.01"/>',
  prev: '<path d="M15 6l-6 6 6 6"/>',
  next: '<path d="M9 6l6 6-6 6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  eye: '<path d="M2 12c1.5-4 5.5-7 10-7s8.5 3 10 7c-1.5 4-5.5 7-10 7S3.5 16 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c5 0 9 4 10 7a11 11 0 0 1-2.6 3.8M6.3 6.4A11 11 0 0 0 2 12c1 3 5 7 10 7a10 10 0 0 0 4-.8M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  share: '<path d="M12 15V4M8 8l4-4 4 4M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>',
  sunrise: '<path d="M4 18h16M7.5 18a4.5 4.5 0 0 1 9 0M12 6v3M5.6 11.6l1.4 1.4M18.4 11.6 17 13M9.5 7.5 12 5l2.5 2.5"/>',
  sunset: '<path d="M4 18h16M7.5 18a4.5 4.5 0 0 1 9 0M12 5v4M5.6 11.6l1.4 1.4M18.4 11.6 17 13M9.5 7.5 12 10l2.5-2.5"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5Z"/>',
  irradiance: '<circle cx="24" cy="24" r="8"/><path d="M24 6v5M24 37v5M6 24h5M37 24h5M11.3 11.3l3.5 3.5M33.2 33.2l3.5 3.5M11.3 36.7l3.5-3.5M33.2 14.8l3.5-3.5"/>',
  cloud: '<path d="M14 38h20a7.5 7.5 0 0 0 .9-14.9A10 10 0 0 0 15.6 26 6 6 0 0 0 14 38Z"/>',
  drop: '<path d="M24 6c6 8 10 13 10 19a10 10 0 0 1-20 0c0-6 4-11 10-19Z"/>',
  uv: '<circle cx="24" cy="17" r="6"/><path d="M24 4v3M11 17h3M34 17h3M14.8 7.8l2.1 2.1M33.2 7.8l-2.1 2.1"/>',
};

/** A small UI icon, stroked in the current colour. Icons named "irradiance", "cloud", "drop" and "uv" sit on a 48 grid. */
export function icon(name: keyof typeof UI | string, size = 16, strokeWidth = 1.8): string {
  const big = name === "irradiance" || name === "cloud" || name === "drop" || name === "uv";
  const extra = name === "uv" ? `<text x="24" y="43" text-anchor="middle" font-size="12" font-weight="600" stroke="none" fill="currentColor">UV</text>` : "";
  return `<svg style="width:${size / 16}rem;height:${size / 16}rem" viewBox="0 0 ${big ? 48 : 24} ${big ? 48 : 24}" fill="none" stroke="currentColor" stroke-width="${big ? 2.2 : strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${UI[name] ?? ""}${extra}</svg>`;
}

/** A small UI icon inside a chart's <svg>, centred on (x, y), in the stroke colour given. */
export function iconAt(name: string, x: number, y: number, size: number, stroke: string): string {
  const scale = size / 24;
  return `<g transform="translate(${(x - size / 2).toFixed(1)} ${(y - size / 2).toFixed(1)}) scale(${scale.toFixed(3)})" fill="none" stroke="${stroke}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${UI[name] ?? ""}</g>`;
}
