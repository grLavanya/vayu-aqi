import { moodFromAqi } from './mood.js';

export type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'night';

export function getPartOfDay(hour: number): PartOfDay {
    if (hour >= 5 && hour < 12) return 'morning';
    if (hour >= 12 && hour < 17) return 'afternoon';
    if (hour >= 17 && hour < 22) return 'evening';
    return 'night';
}

/** Cache key shared by the server and client plan caches. */
export function getPlanCacheKey(
    station: string,
    aqi: number,
    chips: string[],
    localHour: number,
): string {
    const aqiBand = moodFromAqi(aqi);
    const sortedChips = [...chips].sort().join(',');
    const partOfDay = getPartOfDay(localHour);
    return `${(station || 'default').trim().toLowerCase()}::${aqiBand}::${sortedChips}::${partOfDay}`;
}