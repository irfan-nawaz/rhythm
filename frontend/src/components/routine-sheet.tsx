'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ExercisePicker } from '@/components/exercise-picker';
import { ServingsStepper } from '@/components/kitchen-kit';
import { BusyButton, FormField, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, errorMessage, type ExerciseKind, type Routine } from '@/lib/api';

interface Row {
  exerciseId: string;
  name: string;
  kind: ExerciseKind;
  sets: number;
  reps: string;
}

const counted = (kind: ExerciseKind) => kind === 'weight_reps' || kind === 'bodyweight_reps';

/**
 * Add or change a routine: a name ("Push day") and the exercises in order,
 * each with sets and the reps to aim for.
 */
export function RoutineSheet({ open, onOpenChange, routine }: { open: boolean; onOpenChange: (open: boolean) => void; routine: Routine | null }) {
  const t = useTranslations('fitness.routine');
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(routine?.name ?? '');
    setEmoji(routine?.emoji ?? '');
    setRows((routine?.exercises ?? []).map((e) => ({ exerciseId: e.exerciseId, name: e.name, kind: e.kind, sets: e.sets, reps: e.reps == null ? '' : String(e.reps) })));
    setError(null);
    setConfirming(false);
  }, [open, routine]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['routines'] });
  };
  const save = useMutation({
    mutationFn: (body: unknown) => (routine ? api.patch(`/api/routines/${routine.id}`, body) : api.post('/api/routines', body)),
    onSuccess: () => {
      toast.success(routine ? t('saved') : t('added', { name: name.trim() }));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/routines/${routine!.id}`),
    onSuccess: () => {
      toast.success(t('deleted'));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const update = (index: number, patch: Partial<Row>) => setRows((list) => list.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const move = (index: number, by: number) =>
    setRows((list) => {
      const next = [...list];
      const [row] = next.splice(index, 1);
      next.splice(index + by, 0, row!);
      return next;
    });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError(t('nameNeeded'));
    const exercises = [];
    for (const r of rows) {
      const reps = r.reps.trim() === '' ? null : Number(r.reps);
      if (reps !== null && (!Number.isInteger(reps) || reps < 1 || reps > 100)) return setError(t('repsInvalid', { name: r.name }));
      exercises.push({ exerciseId: r.exerciseId, sets: r.sets, reps: counted(r.kind) ? reps : null });
    }
    setError(null);
    save.mutate({ name: name.trim(), emoji: emoji.trim() || null, exercises });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={routine ? t('editTitle') : t('addTitle')} description={t('description')}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <div className="grid grid-cols-[4.5rem_1fr] gap-3">
          <FormField label={t('emoji')}>{(id) => <Input id={id} value={emoji} maxLength={16} onChange={(e) => setEmoji(e.target.value)} placeholder="🏋️" className="text-center text-xl" />}</FormField>
          <FormField label={t('name')}>{(id) => <Input id={id} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} />}</FormField>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="font-semibold">{t('exercises')}</legend>
          {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t('noExercises')}</p> : null}
          <ol className="flex flex-col divide-y rounded-2xl border">
            {rows.map((r, index) => (
              <li key={`${r.exerciseId}-${index}`} className="flex flex-col gap-2 px-3 py-3">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-semibold">{r.name}</span>
                  <Button type="button" variant="ghost" size="icon" aria-label={t('moveUp', { name: r.name })} disabled={index === 0} onClick={() => move(index, -1)}>
                    <ArrowUp />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={t('moveDown', { name: r.name })} disabled={index === rows.length - 1} onClick={() => move(index, 1)}>
                    <ArrowDown />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={t('remove', { name: r.name })} onClick={() => setRows((list) => list.filter((_, i) => i !== index))}>
                    <X />
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <ServingsStepper value={r.sets} onChange={(sets) => update(index, { sets })} label={t('setsOf', { name: r.name })} max={20} />
                  <span className="text-muted-foreground">{t('sets', { count: r.sets })}</span>
                  {counted(r.kind) ? (
                    <label className="flex items-center gap-2">
                      <span className="text-muted-foreground">×</span>
                      <Input inputMode="numeric" value={r.reps} onChange={(e) => update(index, { reps: e.target.value })} placeholder="8" aria-label={t('repsOf', { name: r.name })} className="w-16 text-center" />
                      <span className="text-muted-foreground">{t('reps')}</span>
                    </label>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
          <Button type="button" variant="outline" className="self-start" onClick={() => setPicking(true)}>
            <Plus aria-hidden />
            {t('addExercise')}
          </Button>
        </fieldset>

        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        {confirming ? (
          <p role="alert" className="rounded-xl bg-late-soft px-3 py-2 text-late-ink">
            {t('deleteConfirm')}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          {routine ? (
            <BusyButton type="button" variant="ghost" className="text-destructive" onClick={() => (confirming ? remove.mutate() : setConfirming(true))} busy={remove.isPending}>
              {confirming ? t('deleteYes') : t('delete')}
            </BusyButton>
          ) : (
            <span />
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {routine ? t('save') : t('add')}
          </BusyButton>
        </div>
      </form>
      <ExercisePicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(e) => setRows((list) => [...list, { exerciseId: e.id, name: e.name, kind: e.kind, sets: 3, reps: counted(e.kind) ? '10' : '' }])}
      />
    </Sheet>
  );
}
