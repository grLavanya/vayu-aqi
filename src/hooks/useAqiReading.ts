import { useCallback, useEffect, useState } from 'react';
import {
    fetchAqiByCoords,
    getLastLocation,
    saveLastLocation,
    type AqiReading,
} from '@/lib/aqiService';
import { getErrorMessage } from '@/lib/errors';

interface LocationRequest {
    lat: number;
    lon: number;
    city: string;
}

const DEFAULT_ERROR_MESSAGE = "We couldn't fetch the air reading right now";

/** Loads the AQI reading for a chosen location and restores the last one on first load. */
export function useAqiReading() {
    const [reading, setReading] = useState<AqiReading | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [lastRequest, setLastRequest] = useState<LocationRequest | null>(null);

    const selectLocation = useCallback(
        async (lat: number, lon: number, cityName: string) => {
            setLoading(true);
            setError(null);
            setLastRequest({ lat, lon, city: cityName });

            try {
                const next = await fetchAqiByCoords(lat, lon, cityName);
                setReading(next);
                saveLastLocation({
                    name: next.city || cityName,
                    latitude: lat,
                    longitude: lon,
                });
            } catch (err) {
                setError(getErrorMessage(err, DEFAULT_ERROR_MESSAGE));
            } finally {
                setLoading(false);
            }
        },
        [],
    );

    // On first load there is no default city: only restore the last saved one.
    useEffect(() => {
        const saved = getLastLocation();
        if (saved) {
            void selectLocation(saved.latitude, saved.longitude, saved.name);
        }
    }, [selectLocation]);

    const retry = useCallback(() => {
        if (lastRequest) {
            void selectLocation(lastRequest.lat, lastRequest.lon, lastRequest.city);
        }
    }, [lastRequest, selectLocation]);

    return {
        reading,
        loading,
        error,
        canRetry: lastRequest !== null,
        selectLocation,
        retry,
    };
}