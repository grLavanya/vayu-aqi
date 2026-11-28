import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import handler from './aqi';

const MUMBAI_QUERY = { lat: '19.076', lon: '72.8777', city: 'Mumbai' };
const SENSOR_ID = 11;

function jsonResponse(data: unknown) {
    return { ok: true, status: 200, json: () => Promise.resolve(data) };
}

/** Fake network: one fresh OpenAQ station reporting `stationPm25`, plus an Open-Meteo estimate of 40. */
function mockNetwork(stationPm25: number) {
    const recent = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    return vi.fn((input: unknown) => {
        const url = String(input);

        if (url.includes('/v3/locations?')) {
            return Promise.resolve(
                jsonResponse({
                    results: [
                        {
                            id: 1,
                            name: 'Test Station',
                            coordinates: { latitude: 19.07, longitude: 72.87 },
                            datetimeLast: { utc: recent },
                            sensors: [{ id: SENSOR_ID, parameter: { name: 'pm25' } }],
                        },
                    ],
                    meta: { found: 1 },
                }),
            );
        }
        if (url.includes('/latest')) {
            return Promise.resolve(
                jsonResponse({
                    results: [{ sensorsId: SENSOR_ID, value: stationPm25, datetime: { utc: recent } }],
                }),
            );
        }
        if (url.includes('open-meteo')) {
            return Promise.resolve(
                jsonResponse({ current: { pm2_5: 40, pm10: 60, time: recent } }),
            );
        }
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });
}

interface MockResponse {
    setHeader: () => void;
    status: () => MockResponse;
    json: (data: Record<string, unknown>) => MockResponse;
}

async function callHandler(): Promise<Record<string, unknown>> {
    let jsonBody: Record<string, unknown> = {};
    const res: MockResponse = {
        setHeader: () => undefined,
        status: () => res,
        json: (data) => {
            jsonBody = data;
            return res;
        },
    };
    await handler(
        { query: MUMBAI_QUERY } as unknown as VercelRequest,
        res as unknown as VercelResponse,
    );
    return jsonBody;
}

describe('API /api/aqi sensor sanity', () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.OPENAQ_API_KEY;

    beforeEach(() => {
        process.env.OPENAQ_API_KEY = 'test_key';
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        if (originalKey === undefined) {
            delete process.env.OPENAQ_API_KEY;
        } else {
            process.env.OPENAQ_API_KEY = originalKey;
        }
        vi.restoreAllMocks();
    });

    it('ignores a station that reports 0 and falls back to the modelled estimate', async () => {
        globalThis.fetch = mockNetwork(0) as unknown as typeof fetch;
        const body = await callHandler();
        expect(body.source).toBe('Modelled estimate (CAMS via Open-Meteo)');
        expect(body.pm25).toBe(40);
    });

    it('still uses a station with a normal positive reading', async () => {
        globalThis.fetch = mockNetwork(79) as unknown as typeof fetch;
        const body = await callHandler();
        expect(body.source).toBe('OpenAQ');
        expect(body.pm25).toBe(79);
    });
});