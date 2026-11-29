import { useState } from 'react';
import { Wind } from 'lucide-react';
import LocationBar from './components/LocationBar';
import HazeBackground from './components/HazeBackground';
import ReadingSection from './components/ReadingSection';
import ProfileChips from './components/ProfileChips';
import PlanSheet from './components/PlanSheet';
import InfoSections from './components/InfoSections';
import Sheet from './components/Sheet';
import { useAqiReading } from './hooks/useAqiReading';
import { usePlan } from './hooks/usePlan';
import { useMoodTheme } from './hooks/useMoodTheme';
import { EMPTY_PROFILE, type HouseholdProfile } from '@/lib/planService';

export default function App() {
  const { reading, loading, error, canRetry, selectLocation, retry } = useAqiReading();
  const [profile, setProfile] = useState<HouseholdProfile>(EMPTY_PROFILE);
  const { plan, loading: planLoading } = usePlan(reading, profile);
  useMoodTheme(reading);

  return (
    <div className="relative min-h-screen text-[var(--mood-ink)]">
      <HazeBackground />

      <div className="relative z-10 mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-12">
        <header className="flex flex-col gap-6">
          <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
            <Wind
              className="h-7 w-7"
              style={{ color: 'var(--mood-accent)' }}
              aria-hidden="true"
            />
            <span>Vayu</span>
          </h1>
          <LocationBar
            reading={reading}
            onSelectLocation={selectLocation}
            loading={loading}
          />
        </header>

        <main className="flex flex-col gap-6">
          <ReadingSection
            reading={reading}
            loading={loading}
            error={error}
            canRetry={canRetry}
            onRetry={retry}
          />

          <Sheet className="p-6">
            <ProfileChips profile={profile} onChange={setProfile} />
          </Sheet>

          {reading && (
            <>
              <PlanSheet plan={plan} loading={planLoading} city={reading.city} />
              <InfoSections plan={plan} loading={planLoading} />
            </>
          )}
        </main>

        <footer className="pb-16 text-center text-xs opacity-60">
          Vayu informs, it doesn't replace medical advice.
        </footer>
      </div>
    </div>
  );
}