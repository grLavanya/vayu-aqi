import { useEffect } from 'react';
import type { AqiReading } from '@/lib/aqiService';
import { moodFromAqi, type Mood } from '@/lib/mood';

/** Sets the data-mood attribute that drives the colour palette. */
export function useMoodTheme(reading: AqiReading | null): void {
    const mood: Mood = reading ? moodFromAqi(reading.aqi) : 'clear';

    useEffect(() => {
        document.documentElement.setAttribute('data-mood', mood);
    }, [mood]);
}