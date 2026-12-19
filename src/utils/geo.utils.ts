export type PolygonCoordinate = [number, number]; // [lat, lng]

export function isPointInPolygon(
  pointLat: number,
  pointLng: number,
  polygon: PolygonCoordinate[],
): boolean {
  const n = polygon.length;

  if (n < 3) {
    return false;
  }

  let inside = false;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [iLat, iLng] = polygon[i];
    const [jLat, jLng] = polygon[j];

    const intersects =
      iLng > pointLng !== jLng > pointLng &&
      pointLat < ((jLat - iLat) * (pointLng - iLng)) / (jLng - iLng) + iLat;

    if (intersects) {
      inside = !inside;
    }
  }

  return inside;
}

export function parsePolygon(raw: unknown): PolygonCoordinate[] {
  if (!Array.isArray(raw)) return [];

  const result: PolygonCoordinate[] = [];

  for (const vertex of raw) {
    if (
      Array.isArray(vertex) &&
      vertex.length >= 2 &&
      typeof vertex[0] === 'number' &&
      typeof vertex[1] === 'number'
    ) {
      result.push([vertex[0], vertex[1]]);
    } else {
      return [];
    }
  }

  return result;
}

/** Great-circle distance in kilometres between two WGS84 coordinates. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  return haversineDistanceMeters(lat1, lng1, lat2, lng2) / 1_000;
}

/** Great-circle distance in meters between two WGS84 coordinates. */
export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const earthRadiusMeters = 6_371_000;
  const toRad = (value: number): number => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.min(1, Math.sqrt(a)));
}
