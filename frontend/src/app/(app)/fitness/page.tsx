'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Play, Plus } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { useStartWorkout } from '@/components/fitness-kit';
import { BusyButton, EmptyState, ErrorNote, Loading, PageHeader } from '@/components/kit';
import { useMe } from '@/components/me';
import { RoutineSheet } from '@/components/routine-sheet';
import { StartWorkoutSheet } from '@/components/start-workout-sheet';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type Routine, type RoutinesResponse, type WorkoutSummary } from '@/lib/api';
import { formatClock, formatDateTime, mondayOf, nowIn, relativeDay } from '@/lib/time';
import { cn } from '@/lib/utils';

/** A workout left open longer than this is shown as not finished rather than in progress. */
const STALE_HOURS = 12;

export default function FitnessPage() {
  const t = useTranslations('fitness');
  const locale = useLocale();
  const me = useMe();
  const kg = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const workouts = useQuery({ queryKey: ['workouts'], queryFn: () => api.get<{ workouts: WorkoutSummary[] }>('/api/workouts?limit=30') });
  const routines = useQuery({ queryKey: ['routines'], queryFn: () => api.get<RoutinesResponse>('/api/routines') });
  const [starting, setStarting] = useState(false);
  // undefined: closed; null: a new routine.
  const [editing, setEditing] = useState<Routine | null | undefined>(undefined);
  const { start, busy, pendingBody } = useStartWorkout();

  const header = (
    <PageHeader
      title={t('title')}
      action={
        <Button onClick={() => setStarting(true)}>
          <Plus aria-hidden />
          {t('start')}
        </Button>
      }
    />
  );
  if (workouts.isPending || routines.isPending) return (<>{header}<Loading /></>);
  if (workouts.isError) return (<>{header}<ErrorNote message={errorMessage(workouts.error)} onRetry={() => workouts.refetch()} /></>);
  if (routines.isError) return (<>{header}<ErrorNote message={errorMessage(routines.error)} onRetry={() => routines.refetch()} /></>);

  const list = workouts.data.workouts;
  const open = list.find((w) => !w.endedAt) ?? null;
  const done = list.filter((w) => w.endedAt || w.setCount > 0);
  const today = nowIn(me.timezone).date;
  const weekStart = mondayOf(today);
  const localDay = (iso: string) => nowIn(me.timezone, new Date(iso)).date;
  const thisWeek = done.filter((w) => localDay(w.startedAt) >= weekStart);
  // Ad-hoc workouts worth repeating: the latest of each name, not from a routine.
  const recent = [...new Map(done.filter((w) => !w.routineId && w.setCount > 0).map((w) => [w.title.toLowerCase(), w])).values()]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 3);

  return (
    <>
      {header}

      {open ? <InProgress workout={open} timezone={me.timezone} /> : null}

      <Routines
        data={routines.data}
        today={today}
        timezone={me.timezone}
        busy={busy}
        startingId={pendingBody?.routineId ?? null}
        onStart={(id) => start({ routineId: id })}
        onEdit={setEditing}
      />

      <section aria-label={t('thisWeek')} className="mt-8 mb-8 grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-muted p-4">
          <p className="text-3xl font-bold">{thisWeek.length}</p>
          <p className="text-muted-foreground">{t('workoutsThisWeek', { count: thisWeek.length })}</p>
        </div>
        <div className="rounded-2xl bg-muted p-4">
          <p className="text-3xl font-bold">{kg.format(thisWeek.reduce((sum, w) => sum + w.volumeKg, 0))}</p>
          <p className="text-muted-foreground">{t('kgThisWeek')}</p>
        </div>
      </section>

      <h2 className="mb-2 text-lg font-bold">{t('history')}</h2>
      {done.length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyBody')} />
      ) : (
        <ul className="divide-y">
          {done.map((w) => (
            <li key={w.id}>
              <Link href={`/fitness/workouts/${w.id}`} className="flex min-h-16 items-center gap-3 rounded-xl px-2 py-3 hover:bg-muted">
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{w.title}</span>
                  <span className="block text-sm text-muted-foreground">
                    {formatDateTime(w.startedAt, me.timezone, locale)}, {t('sets', { count: w.setCount })}
                    {w.volumeKg > 0 ? `, ${kg.format(w.volumeKg)} kg` : ''}
                  </span>
                  {w.exercises.length > 0 ? <span className="block truncate text-sm text-muted-foreground">{w.exercises.join(', ')}</span> : null}
                </span>
                <ChevronRight size={20} className="text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}

      <StartWorkoutSheet
        open={starting}
        onOpenChange={setStarting}
        routines={routines.data.routines}
        recent={recent}
        inProgress={open && open.setCount > 0 ? open : null}
        timezone={me.timezone}
      />
      <RoutineSheet open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)} routine={editing ?? null} />
    </>
  );
}

/** The workout left open: resume it, or let an empty one go. */
function InProgress({ workout, timezone }: { workout: WorkoutSummary; timezone: string }) {
  const t = useTranslations('fitness');
  const stale = Date.now() - Date.parse(workout.startedAt) > STALE_HOURS * 3_600_000;
  return (
    <section aria-labelledby="in-progress" className={cn('mb-8 rounded-3xl p-5', stale ? 'bg-muted' : 'bg-late-soft text-late-ink')}>
      <p id="in-progress" className="text-sm font-semibold">
        {stale ? t('notFinished') : t('inProgress')}
      </p>
      <p className="mt-1 text-2xl font-bold">{workout.title}</p>
      <p className="mt-1">
        {workout.setCount > 0
          ? t('progressSets', { count: workout.setCount, time: formatClock(workout.startedAt, timezone) })
          : t('progressEmpty', { time: formatClock(workout.startedAt, timezone) })}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button asChild>
          <Link href={`/fitness/workouts/${workout.id}`}>
            <Play aria-hidden />
            {t('resume')}
          </Link>
        </Button>
        {workout.setCount === 0 ? <DiscardButton id={workout.id} /> : null}
      </div>
    </section>
  );
}

/** An empty workout left open: take it away. */
function DiscardButton({ id }: { id: string }) {
  const t = useTranslations('fitness');
  const queryClient = useQueryClient();
  const discard = useMutation({
    mutationFn: () => api.del(`/api/workouts/${id}`),
    onSuccess: () => {
      toast.success(t('discarded'));
      void queryClient.invalidateQueries({ queryKey: ['workouts'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <BusyButton variant="ghost" onClick={() => discard.mutate()} busy={discard.isPending}>
      {t('discard')}
    </BusyButton>
  );
}

/**
 * Routines, each startable in one tap; the one done longest ago is marked up
 * next, for people who rotate push, pull and legs.
 */
function Routines({
  data,
  today,
  timezone,
  busy,
  startingId,
  onStart,
  onEdit,
}: {
  data: RoutinesResponse;
  today: string;
  timezone: string;
  busy: boolean;
  startingId: string | null;
  onStart: (id: string) => void;
  onEdit: (routine: Routine | null) => void;
}) {
  const t = useTranslations('fitness');
  const locale = useLocale();
  const lastDone = (iso: string) => relativeDay(nowIn(timezone, new Date(iso)).date, today, locale);
  return (
    <section aria-labelledby="routines">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="routines" className="text-lg font-bold">
          {t('routines')}
        </h2>
        <Button variant="ghost" size="sm" onClick={() => onEdit(null)}>
          <Plus aria-hidden />
          {t('newRoutine')}
        </Button>
      </div>
      {data.routines.length === 0 ? (
        <div className="rounded-3xl border border-dashed p-5">
          <p className="font-semibold">{t('noRoutinesTitle')}</p>
          <p className="mt-1 text-muted-foreground">{t('noRoutinesBody')}</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.routines.map((r) => {
            const next = r.id === data.upNext;
            return (
              <li key={r.id} className={cn('flex items-center gap-3 rounded-3xl p-4', next ? 'bg-primary text-primary-foreground' : 'bg-muted')}>
                <button
                  type="button"
                  onClick={() => onEdit(r)}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl text-left outline-none focus-visible:ring-3 focus-visible:ring-ring"
                  aria-label={t('editRoutine', { name: r.name })}
                >
                  <span aria-hidden className="text-2xl">
                    {r.emoji ?? '🏋️'}
                  </span>
                  <span className="min-w-0 flex-1">
                    {next ? <span className="block text-sm font-semibold opacity-80">{t('upNext')}</span> : null}
                    <span className="block truncate text-lg font-bold">{r.name}</span>
                    <span className={cn('block truncate text-sm', next ? 'opacity-80' : 'text-muted-foreground')}>
                      {r.exercises.length > 0 ? r.exercises.map((e) => e.name).join(', ') : t('noExercisesYet')}
                    </span>
                    <span className={cn('block text-sm', next ? 'opacity-80' : 'text-muted-foreground')}>
                      {r.lastDone ? t('lastDone', { day: lastDone(r.lastDone) }) : t('neverDone')}
                    </span>
                  </span>
                </button>
                <BusyButton
                  variant={next ? 'secondary' : 'default'}
                  onClick={() => onStart(r.id)}
                  busy={busy && startingId === r.id}
                  disabled={busy}
                  aria-label={t('startRoutine', { name: r.name })}
                >
                  <Play aria-hidden />
                  {t('startShort')}
                </BusyButton>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
