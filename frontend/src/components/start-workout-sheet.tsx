'use client';

import { Play, RotateCcw } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { WORKOUT_NAMES, useStartWorkout } from '@/components/fitness-kit';
import { BusyButton, FormField, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Routine, WorkoutSummary } from '@/lib/api';
import { formatDay } from '@/lib/time';
import { cn } from '@/lib/utils';

/**
 * "Start a workout": name it (Push day, Upper body, anything), start from a
 * routine, or repeat a recent workout with the same exercises.
 */
export function StartWorkoutSheet({
  open,
  onOpenChange,
  routines,
  recent,
  inProgress,
  timezone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  routines: Routine[];
  /** Recent workouts not from a routine, to repeat. */
  recent: WorkoutSummary[];
  /** The workout in progress with sets, which starting another will finish. */
  inProgress: WorkoutSummary | null;
  timezone: string;
}) {
  const t = useTranslations('fitness.startSheet');
  const tn = useTranslations('fitness.names');
  const locale = useLocale();
  const { start, busy } = useStartWorkout();
  const [name, setName] = useState('');
  useEffect(() => {
    if (open) setName('');
  }, [open]);

  function submit(event: FormEvent) {
    event.preventDefault();
    start({ title: name.trim() || undefined });
  }
  const day = (iso: string) => formatDay(new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(iso)), locale, 'short');

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('title')}>
      <div className="flex flex-col gap-6">
        {inProgress && inProgress.setCount > 0 ? (
          <p className="rounded-xl bg-late-soft px-3 py-2 text-late-ink">{t('willFinish', { title: inProgress.title, count: inProgress.setCount })}</p>
        ) : null}

        <form onSubmit={submit} className="flex flex-col gap-3">
          <FormField label={t('name')}>
            {(id) => <Input id={id} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} />}
          </FormField>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('suggestions')}>
            {WORKOUT_NAMES.map((key) => {
              const label = tn(key);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={name === label}
                  onClick={() => setName(label)}
                  className={cn(
                    'min-h-9 rounded-full border px-3 text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring',
                    name === label ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <BusyButton type="submit" busy={busy} className="self-start">
            <Play aria-hidden />
            {name.trim() ? t('startNamed', { name: name.trim() }) : t('startEmpty')}
          </BusyButton>
        </form>

        {routines.length > 0 ? (
          <section aria-labelledby="start-routines">
            <h3 id="start-routines" className="mb-1 font-semibold">
              {t('fromRoutine')}
            </h3>
            <ul className="divide-y rounded-2xl border">
              {routines.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                  <span aria-hidden className="text-xl">
                    {r.emoji ?? '🏋️'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{r.name}</span>
                    <span className="block truncate text-sm text-muted-foreground">{r.exercises.map((e) => e.name).join(', ') || t('noExercises')}</span>
                  </span>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => start({ routineId: r.id })}>
                    {t('start')}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {recent.length > 0 ? (
          <section aria-labelledby="start-repeat">
            <h3 id="start-repeat" className="mb-1 font-semibold">
              {t('repeat')}
            </h3>
            <ul className="divide-y rounded-2xl border">
              {recent.map((w) => (
                <li key={w.id} className="flex items-center gap-3 px-3 py-2">
                  <RotateCcw aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{w.title}</span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {day(w.startedAt)}, {w.exercises.join(', ')}
                    </span>
                  </span>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => start({ repeatOf: w.id })}>
                    {t('repeatButton')}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Sheet>
  );
}
