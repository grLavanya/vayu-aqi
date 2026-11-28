import { useEffect, useState } from 'react';
import type { AqiReading } from '@/lib/aqiService';
import { getPlan, type HouseholdProfile, type Plan } from '@/lib/planService';

const DEBOUNCE_MS = 800;

/** Fetches the day plan for a reading and household, debounced and cancellable. */
export function usePlan(reading: AqiReading | null, profile: HouseholdProfile) {
    const [plan, setPlan] = useState<Plan | null>(null);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!reading) {
            setPlan(null);
            setLoading(false);
            return;
        }

        const controller = new AbortController();
        setLoading(true);

        const timer = setTimeout(async () => {
            try {
                setPlan(await getPlan(reading, profile, controller.signal));
            } catch (err) {
                if (!controller.signal.aborted) {
                    console.error('Plan fetch error:', err);
                }
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false);
                }
            }
        }, DEBOUNCE_MS);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [reading, profile]);

    return { plan, loading };
}