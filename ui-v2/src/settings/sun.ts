/**
 * Sunrise and sunset from coordinates alone (the NOAA approximation, good to a couple of
 * minutes), for when the server sends none. The server's own times always win.
 */
const RAD = Math.PI / 180;

export interface SunTimes {
  /** Unix seconds, or null in a polar day or night. */
  rise: number | null;
  set: number | null;
}

export function sunTimes(date: string, lat: number, lon: number): SunTimes {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return { rise: null, set: null };
  const julianNoon = Date.UTC(year, month - 1, day, 12) / 86_400_000 + 2440587.5;
  const n = Math.round(julianNoon - 2451545.0 + 0.0008);
  const solarNoon = n - lon / 360;
  const anomaly = (357.5291 + 0.98560028 * solarNoon) % 360;
  const centre = 1.9148 * Math.sin(anomaly * RAD) + 0.02 * Math.sin(2 * anomaly * RAD) + 0.0003 * Math.sin(3 * anomaly * RAD);
  const longitude = (anomaly + centre + 180 + 102.9372) % 360;
  const transit = 2451545.0 + solarNoon + 0.0053 * Math.sin(anomaly * RAD) - 0.0069 * Math.sin(2 * longitude * RAD);
  const declination = Math.asin(Math.sin(longitude * RAD) * Math.sin(23.4397 * RAD));
  const cosHour = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * Math.sin(declination)) / (Math.cos(lat * RAD) * Math.cos(declination));
  if (cosHour < -1 || cosHour > 1) return { rise: null, set: null };
  const hour = Math.acos(cosHour) / RAD / 360;
  const seconds = (julian: number) => Math.round((julian - 2440587.5) * 86_400);
  return { rise: seconds(transit - hour), set: seconds(transit + hour) };
}
