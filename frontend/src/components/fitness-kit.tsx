'use client';

// Shared pieces of the Fitness pages: starting a workout (so every way in
// behaves the same and can't start two), and sets written out as text.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api, errorMessage, type ExerciseKind, type SetValues } from '@/lib/api';
import { formatDuration } from '@/lib/time';

export type StartBody = { title?: string; routineId?: string; repeatOf?: string };

/**
 * Start a workout and open it. Stays busy until the workout page shows, so a
 * second tap while it loads can't start another. The API keeps one workout
 * in progress anyway: an empty one is reused, one with sets is finished.
 */
export function useStartWorkout() {
  const t = useTranslations('fitness');
  const router = useRouter();
  const queryClient = useQueryClient();
  const start = useMutation({
    mutationFn: (body: StartBody) => api.post<{ workout: { id: string }; finished: { id: string; title: string } | null }>('/api/workouts', body),
    onSuccess: ({ workout, finished }) => {
      if (finished) toast.success(t('finishedPrevious', { title: finished.title }));
      void queryClient.invalidateQueries({ queryKey: ['workouts'] });
      void queryClient.invalidateQueries({ queryKey: ['routines'] });
      router.push(`/fitness/workouts/${workout.id}`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return { start: (body: StartBody) => start.mutate(body), busy: start.isPending || start.isSuccess, pendingBody: start.variables };
}

/** "65 kg × 8", "12 reps + 5 kg", "5.00 km in 25 min". */
export function useSetText() {
  const t = useTranslations('workout');
  const locale = useLocale();
  const kg = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const km = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const one = (kind: ExerciseKind, s: SetValues): string => {
    switch (kind) {
      case 'weight_reps':
        return t('liftValue', { weight: kg.format(s.weightKg ?? 0), reps: String(s.reps ?? 0) });
      case 'bodyweight_reps':
        return s.weightKg ? t('repsPlus', { reps: s.reps ?? 0, weight: kg.format(s.weightKg) }) : t('repsValue', { reps: s.reps ?? 0 });
      case 'duration':
        return formatDuration(s.durationSec ?? 0);
      case 'distance_duration':
        return t('runValue', { km: km.format((s.distanceM ?? 0) / 1000), time: formatDuration(s.durationSec ?? 0) });
    }
  };

  /** Several sets in a line: those at the same weight share it, "62.5 kg × 8, 8, 8". */
  const summary = (kind: ExerciseKind, sets: SetValues[]): string => {
    if (kind === 'weight_reps') {
      const groups: { weight: number; reps: number[] }[] = [];
      for (const s of sets) {
        const weight = s.weightKg ?? 0;
        const last = groups.at(-1);
        if (last && last.weight === weight) last.reps.push(s.reps ?? 0);
        else groups.push({ weight, reps: [s.reps ?? 0] });
      }
      return groups.map((g) => t('liftValue', { weight: kg.format(g.weight), reps: g.reps.join(', ') })).join('; ');
    }
    if (kind === 'bodyweight_reps') return t('repsList', { reps: sets.map((s) => s.reps ?? 0).join(', ') });
    return sets.map((s) => one(kind, s)).join(', ');
  };

  return { one, summary };
}

/** Names people give workouts, offered when starting one. */
export const WORKOUT_NAMES = ['push', 'pull', 'legs', 'upper', 'lower', 'full', 'cardio'] as const;
