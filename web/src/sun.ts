const RAD = Math.PI / 180;

/**
 * Approximate solar position for a latitude, day of year and local solar time (hours).
 * Returns azimuth in degrees clockwise from north and altitude in degrees.
 */
export function sunPosition(latDeg: number, dayOfYear: number, hour: number) {
  const decl = 23.44 * RAD * Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365);
  const lat = latDeg * RAD;
  const ha = (hour - 12) * 15 * RAD;
  const alt = Math.asin(Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat)) + Math.PI;
  return { azimuth: az / RAD, altitude: alt / RAD };
}

/** Day of year for each season: late June, and late February for good skiing light. */
export const SEASON_DAY = { summer: 172, winter: 55 } as const;
