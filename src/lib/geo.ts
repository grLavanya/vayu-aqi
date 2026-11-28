/** Rough bounding box of India, used to reject coordinates outside the supported area. */
export const INDIA_BOUNDS = {
    minLat: 6,
    maxLat: 37,
    minLon: 68,
    maxLon: 98,
} as const;

const EARTH_RADIUS_KM = 6371;

export function isWithinIndia(lat: number, lon: number): boolean {
    return (
        lat >= INDIA_BOUNDS.minLat &&
        lat <= INDIA_BOUNDS.maxLat &&
        lon >= INDIA_BOUNDS.minLon &&
        lon <= INDIA_BOUNDS.maxLon
    );
}

function toRadians(degrees: number): number {
    return (degrees * Math.PI) / 180;
}

/** Great-circle (haversine) distance in km, rounded to one decimal place. */
export function haversineKm(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
): number {
    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(EARTH_RADIUS_KM * c * 10) / 10;
}