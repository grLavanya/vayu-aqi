import { AlertCircle, RotateCw, Wind } from 'lucide-react';
import type { AqiReading } from '@/lib/aqiService';
import AqiHero from './AqiHero';
import Sheet from './Sheet';

interface ReadingSectionProps {
    reading: AqiReading | null;
    loading: boolean;
    error: string | null;
    canRetry: boolean;
    onRetry: () => void;
}

function LoadingState() {
    return (
        <Sheet className="flex flex-col items-center justify-center p-10 text-center">
            <RotateCw
                className="h-8 w-8 animate-spin opacity-60"
                style={{ color: 'var(--mood-accent)' }}
                aria-hidden="true"
            />
            <p role="status" className="mt-3 text-sm font-medium opacity-75">
                Fetching air quality reading…
            </p>
        </Sheet>
    );
}

interface ErrorStateProps {
    message: string;
    canRetry: boolean;
    onRetry: () => void;
}

function ErrorState({ message, canRetry, onRetry }: ErrorStateProps) {
    return (
        <Sheet className="p-8 text-center">
            <div role="alert" className="flex flex-col items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
                    <AlertCircle className="h-6 w-6" aria-hidden="true" />
                </div>
                <h2 className="text-xl font-bold tracking-tight">
                    We couldn't fetch the air reading right now
                </h2>
                <p className="max-w-md text-sm opacity-70">{message}</p>
                {canRetry && (
                    <button
                        type="button"
                        onClick={onRetry}
                        className="mt-2 inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--mood-accent)]"
                        style={{ backgroundColor: 'var(--mood-accent)' }}
                    >
                        <RotateCw className="h-4 w-4" aria-hidden="true" />
                        Retry
                    </button>
                )}
            </div>
        </Sheet>
    );
}

function EmptyState() {
    return (
        <Sheet className="p-8 text-center">
            <div className="flex flex-col items-center gap-3 py-4">
                <div
                    className="flex h-14 w-14 items-center justify-center rounded-full bg-black/[0.04]"
                    style={{ color: 'var(--mood-accent)' }}
                >
                    <Wind className="h-7 w-7" aria-hidden="true" />
                </div>
                <h2 className="text-xl font-bold tracking-tight">
                    Choose your city or use your location to see today's air
                </h2>
                <p className="max-w-md text-sm leading-relaxed opacity-70">
                    Search for any city in India or tap &ldquo;Use my location&rdquo; to view live air
                    quality and gentle, actionable recommendations.
                </p>
            </div>
        </Sheet>
    );
}

/** Hero area: loading, error, reading, or the calm empty state. */
export default function ReadingSection({
    reading,
    loading,
    error,
    canRetry,
    onRetry,
}: ReadingSectionProps) {
    if (loading) return <LoadingState />;
    if (error) return <ErrorState message={error} canRetry={canRetry} onRetry={onRetry} />;
    if (reading) {
        return (
            <Sheet className="p-8">
                <AqiHero reading={reading} />
            </Sheet>
        );
    }
    return <EmptyState />;
}