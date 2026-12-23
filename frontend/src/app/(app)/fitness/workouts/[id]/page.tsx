'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, CircleCheck, Pencil, Plus, RotateCcw, Save, TrendingUp, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ExercisePicker } from '@/components/exercise-picker';
import { useSetText, useStartWorkout } from '@/components/fitness-kit';
import { BusyButton, ErrorNote, Loading } from '@/components/kit';
import { useMe } from '@/components/me';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, errorMessage, type PlanItem, type Ticked, type WorkoutDetail, type WorkoutExercise, type WorkoutSet } from '@/lib/api';
import { formatClock, formatDateTime, formatDay, formatDuration, nowIn } from '@/lib/time';
import { cn } from '@/lib/utils';

/** Minutes since a workout started, kept current while it's in progress. */
function useElapsedMs(startedAt: string | undefined, running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [running]);
  return startedAt ? Math.max(0, now - Date.parse(startedAt)) : 0;
}

export default function WorkoutPage() {
  const t = useTranslations('workout');
  const tNav = useTranslations('nav');
  const tToday = useTranslations('today');
  const locale = useLocale();
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const router = useRouter();
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ['workout', id], queryFn: () => api.get<WorkoutDetail>(`/api/workouts/${id}`) });
  const [picking, setPicking] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState('');
  const { start, busy: starting } = useStartWorkout();
  const running = !!detail.data && !detail.data.workout.endedAt;
  const elapsed = useElapsedMs(detail.data?.workout.startedAt, running);

  const refresh = () => ['workout', 'workouts', 'routines', 'dashboard'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
  const addSet = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<{ ticked: Ticked[] }>(`/api/workouts/${id}/sets`, body),
    onSuccess: ({ ticked }) => {
      // The first set ticks off a Gym task linked to workouts.
      if (ticked.length > 0) {
        toast.success(tToday('tickedOff', { titles: ticked.map((x) => x.title).join(', ') }));
        void queryClient.invalidateQueries({ queryKey: ['today'] });
        void queryClient.invalidateQueries({ queryKey: ['calendar'] });
      }
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const deleteSet = useMutation({
    mutationFn: (setId: string) => api.del(`/api/workouts/${id}/sets/${setId}`),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const patch = useMutation({
    mutationFn: (body: { title?: string; plan?: PlanItem[] }) => api.patch(`/api/workouts/${id}`, body),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const finish = useMutation({
    mutationFn: () => api.patch(`/api/workouts/${id}`, { finished: true }),
    onSuccess: () => {
      toast.success(t('saved'));
      refresh();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/workouts/${id}`),
    onSuccess: () => {
      toast.success(t('deleted'));
      refresh();
      router.push('/fitness');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const saveRoutine = useMutation({
    mutationFn: (name: string) => api.post('/api/routines', { name, fromWorkoutId: id }),
    onSuccess: (_data, name) => {
      toast.success(t('routineSaved', { name }));
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (detail.isPending) return <Loading />;
  if (detail.isError) return <ErrorNote message={errorMessage(detail.error)} onRetry={() => detail.refetch()} />;

  const { workout, exercises, sets } = detail.data;
  const plan = workout.plan;
  const volume = sets.reduce((sum, s) => sum + (s.reps ?? 0) * (s.weightKg ?? 0), 0);
  const kg = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const duration = workout.endedAt ? Date.parse(workout.endedAt) - Date.parse(workout.startedAt) : elapsed;
  const addExercise = (exerciseId: string) => {
    if (plan.some((p) => p.exerciseId === exerciseId) || sets.some((s) => s.exerciseId === exerciseId)) return;
    patch.mutate({ plan: [...plan, { exerciseId, sets: 3, reps: null }] });
  };
  const removeExercise = (exerciseId: string) => patch.mutate({ plan: plan.filter((p) => p.exerciseId !== exerciseId) });

  function rename(event: FormEvent) {
    event.preventDefault();
    if (title.trim() && title.trim() !== workout.title) patch.mutate({ title: title.trim() });
    setRenaming(false);
  }

  return (
    <>
      <Link href="/fitness" className="mt-6 inline-flex items-center gap-1 font-semibold text-muted-foreground">
        <ChevronLeft size={18} aria-hidden /> {tNav('fitness')}
      </Link>

      <header className="mt-3 mb-6">
        {renaming ? (
          <form onSubmit={rename} className="flex items-center gap-2">
            <Input autoFocus value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} aria-label={t('name')} className="h-12 text-xl font-bold" />
            <Button type="submit">{t('saveName')}</Button>
            <Button type="button" variant="ghost" onClick={() => setRenaming(false)}>
              {t('cancel')}
            </Button>
          </form>
        ) : (
          <h1 className="flex items-center gap-1 text-[1.75rem] leading-tight font-bold">
            <span className="min-w-0 break-words">{workout.title}</span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('rename')}
              onClick={() => {
                setTitle(workout.title);
                setRenaming(true);
              }}
            >
              <Pencil />
            </Button>
          </h1>
        )}
        <p className="text-muted-foreground">
          {workout.endedAt
            ? t('finishedAt', { when: formatDateTime(workout.startedAt, me.timezone, locale), duration: formatDuration(Math.round(duration / 60_000) * 60) })
            : t('startedAt', { time: formatClock(workout.startedAt, me.timezone), duration: formatDuration(Math.round(duration / 60_000) * 60) })}
        </p>
        {sets.length > 0 ? (
          <p className="mt-1 font-semibold">
            {volume > 0 ? t('summary', { sets: sets.length, kg: kg.format(volume) }) : t('summarySets', { sets: sets.length })}
          </p>
        ) : null}
      </header>

      {workout.endedAt ? (
        <section aria-label={t('afterTitle')} className="mb-8 flex flex-wrap gap-2 rounded-3xl bg-done-soft p-4">
          <p className="flex w-full items-center gap-2 font-semibold">
            <CircleCheck aria-hidden className="size-5 text-done" />
            {t('afterTitle')}
          </p>
          <BusyButton onClick={() => start({ repeatOf: workout.id })} busy={starting}>
            <RotateCcw aria-hidden />
            {t('repeat')}
          </BusyButton>
          {!workout.routineId && sets.length > 0 ? (
            <BusyButton variant="outline" className="bg-background" onClick={() => saveRoutine.mutate(workout.title)} busy={saveRoutine.isPending} disabled={saveRoutine.isSuccess}>
              <Save aria-hidden />
              {saveRoutine.isSuccess ? t('routineSavedShort') : t('saveRoutine', { name: workout.title })}
            </BusyButton>
          ) : null}
        </section>
      ) : null}

      {exercises.length === 0 ? (
        <div className="mb-6 rounded-3xl border border-dashed p-5 text-center">
          <p className="font-semibold">{t('emptyTitle')}</p>
          <p className="mt-1 text-muted-foreground">{t('emptyBody')}</p>
        </div>
      ) : null}

      <div className="flex flex-col gap-4">
        {exercises.map((exercise) => (
          <ExerciseCard
            key={exercise.exerciseId}
            exercise={exercise}
            sets={sets.filter((s) => s.exerciseId === exercise.exerciseId)}
            timezone={me.timezone}
            busy={addSet.isPending && addSet.variables?.exerciseId === exercise.exerciseId}
            onLog={(body) => addSet.mutate({ exerciseId: exercise.exerciseId, ...body })}
            onDeleteSet={(setId) => deleteSet.mutate(setId)}
            onRemove={plan.some((p) => p.exerciseId === exercise.exerciseId) ? () => removeExercise(exercise.exerciseId) : null}
          />
        ))}
      </div>

      <Button variant="outline" className="mt-4" onClick={() => setPicking(true)}>
        <Plus aria-hidden />
        {t('addExercise')}
      </Button>

      <div className="mt-10 flex flex-wrap items-center justify-between gap-3">
        <BusyButton variant="ghost" className="text-destructive" onClick={() => remove.mutate()} busy={remove.isPending}>
          {sets.length === 0 && !workout.endedAt ? t('discardWorkout') : t('deleteWorkout')}
        </BusyButton>
        {!workout.endedAt ? (
          <BusyButton onClick={() => finish.mutate()} busy={finish.isPending} disabled={sets.length === 0}>
            {t('finish')}
          </BusyButton>
        ) : null}
      </div>

      <ExercisePicker open={picking} onOpenChange={setPicking} onPick={(e) => addExercise(e.id)} />
    </>
  );
}

const counted = (kind: WorkoutExercise['kind']) => kind === 'weight_reps' || kind === 'bodyweight_reps';
const numberOrBlank = (n: number | null, scale = 1) => (n == null ? '' : String(Math.round((n / scale) * 100) / 100));

/**
 * One exercise: its target, what was done last time, the sets so far, and
 * the next set filled in, so logging it is one tap.
 */
function ExerciseCard({
  exercise,
  sets,
  timezone,
  busy,
  onLog,
  onDeleteSet,
  onRemove,
}: {
  exercise: WorkoutExercise;
  sets: WorkoutSet[];
  timezone: string;
  busy: boolean;
  onLog: (body: Record<string, unknown>) => void;
  onDeleteSet: (setId: string) => void;
  onRemove: (() => void) | null;
}) {
  const t = useTranslations('workout');
  const locale = useLocale();
  const text = useSetText();
  const { kind, suggestion, target, last } = exercise;
  const fill = () => ({
    weight: numberOrBlank(suggestion.weightKg),
    reps: numberOrBlank(suggestion.reps),
    minutes: numberOrBlank(suggestion.durationSec, 60),
    km: numberOrBlank(suggestion.distanceM, 1000),
  });
  const [values, setValues] = useState(fill);
  // After each set, the next one is filled in again: the same as the one just done.
  const suggestionKey = `${sets.length}:${suggestion.weightKg}:${suggestion.reps}:${suggestion.durationSec}:${suggestion.distanceM}`;
  useEffect(() => {
    setValues(fill());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionKey]);

  const done = target ? sets.length >= target.sets : false;
  const lastDay = last ? formatDay(nowIn(timezone, new Date(last.startedAt)).date, locale, 'short') : null;

  function log(event: FormEvent) {
    event.preventDefault();
    const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
    const body: Record<string, unknown> = {};
    if (counted(kind)) {
      body.reps = num(values.reps);
      body.weightKg = num(values.weight);
    }
    if (kind === 'duration' || kind === 'distance_duration') body.durationSec = Math.round((num(values.minutes) ?? 0) * 60);
    if (kind === 'distance_duration') body.distanceM = Math.round((num(values.km) ?? 0) * 1000);
    onLog(body);
  }

  const field = (key: keyof typeof values, label: string) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-sm text-muted-foreground">{label}</span>
      <Input
        inputMode="decimal"
        value={values[key]}
        onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
        className="h-12 bg-background text-center text-lg font-semibold"
      />
    </label>
  );

  return (
    <section aria-labelledby={`ex-${exercise.exerciseId}`} className={cn('rounded-3xl p-4', done ? 'bg-done-soft' : 'bg-muted')}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id={`ex-${exercise.exerciseId}`} className="font-bold">
            <Link href={`/fitness/exercises/${exercise.exerciseId}`} className="hover:underline">
              {exercise.name}
            </Link>
          </h2>
          <p className="text-sm text-muted-foreground">
            {target
              ? [target.reps && counted(kind) ? t('target', { sets: target.sets, reps: target.reps }) : t('targetSets', { count: target.sets }), t('progress', { done: sets.length, sets: target.sets })].join(', ')
              : t('setsSoFar', { count: sets.length })}
          </p>
        </div>
        {done ? <CircleCheck aria-label={t('targetDone')} className="mt-0.5 size-5 shrink-0 text-done" /> : null}
        {onRemove && sets.length === 0 ? (
          <Button variant="ghost" size="icon" className="-mt-1 -mr-1" aria-label={t('removeExercise', { name: exercise.name })} onClick={onRemove}>
            <X />
          </Button>
        ) : null}
      </div>

      {last ? (
        <p className="mt-2 text-sm">
          <span className="text-muted-foreground">{t('lastTime', { day: lastDay ?? '' })}</span> <span className="font-semibold">{text.summary(kind, last.sets)}</span>
        </p>
      ) : null}

      {sets.length > 0 ? (
        <ol className="mt-3">
          {sets.map((s, i) => (
            <li key={s.id} className="flex min-h-11 items-center gap-3 border-b border-foreground/10 last:border-0">
              <span className="w-6 text-muted-foreground tabular-nums">{i + 1}</span>
              <span className="flex-1 font-semibold tabular-nums">{text.one(kind, s)}</span>
              <Button variant="ghost" size="icon" onClick={() => onDeleteSet(s.id)} aria-label={t('deleteSet', { n: i + 1, exercise: exercise.name })}>
                <X />
              </Button>
            </li>
          ))}
        </ol>
      ) : null}

      <form onSubmit={log} className="mt-3 flex flex-col gap-2">
        <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
          {kind === 'weight_reps' ? (
            <>
              {field('weight', t('weight'))}
              {field('reps', t('reps'))}
            </>
          ) : null}
          {kind === 'bodyweight_reps' ? (
            <>
              {field('reps', t('reps'))}
              {field('weight', t('extraWeight'))}
            </>
          ) : null}
          {kind === 'duration' ? (
            <>
              {field('minutes', t('minutes'))}
              <span />
            </>
          ) : null}
          {kind === 'distance_duration' ? (
            <>
              {field('km', t('distance'))}
              {field('minutes', t('minutes'))}
            </>
          ) : null}
          <BusyButton type="submit" busy={busy} className="h-12">
            {t('logSet', { n: sets.length + 1 })}
          </BusyButton>
        </div>
        {suggestion.up && sets.length === 0 ? (
          <p className="flex items-center gap-1.5 text-sm font-semibold text-done">
            <TrendingUp aria-hidden className="size-4" />
            {kind === 'bodyweight_reps' ? t('upReps') : t('upWeight')}
          </p>
        ) : null}
      </form>
    </section>
  );
}
