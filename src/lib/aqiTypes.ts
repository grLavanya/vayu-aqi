/** One air-quality reading as returned by /api/aqi and used across the app. */
export interface AqiReading {
    aqi: number;
    pm25: number;
    pm10: number | null;
    city: string;
    source: string;
    station: string;
    distanceKm: number;
    timestamp: number;
    /** Only present outside production, for local debugging. */
    fallbackReason?: string;
    keyPresent?: boolean;
}