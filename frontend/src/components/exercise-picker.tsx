'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { BusyButton, FormField, Loading, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, errorMessage, type Exercise, type ExerciseKind } from '@/lib/api';

const EQUIPMENT = ['Barbell', 'Dumbbell', 'Cable', 'Machine', 'Bodyweight', 'Kettlebell', 'Band', 'Other'] as const;
const KINDS: ExerciseKind[] = ['weight_reps', 'bodyweight_reps', 'duration', 'distance_duration'];

export function ExercisePicker({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: (exercise: Exercise) => void }) {
  const t = useTranslations('workout');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const exercises = useQuery({
    queryKey: ['exercises'],
    queryFn: () => api.get<{ exercises: Exercise[] }>('/api/exercises'),
    staleTime: 10 * 60_000,
  });
  useEffect(() => {
    if (!open) {
      setQuery('');
      setCreating(false);
    }
  }, [open]);

  const needle = query.trim().toLowerCase();
  const all = exercises.data?.exercises ?? [];
  const list = all.filter((e) => !needle || e.name.toLowerCase().includes(needle) || e.muscleGroup.toLowerCase().includes(needle));
  const groups = [...new Set(list.map((e) => e.muscleGroup))];
  const pick = (e: Exercise) => {
    onPick(e);
    onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={creating ? t('newExerciseTitle') : t('chooseExercise')}>
      {creating ? (
        <NewExercise name={query.trim()} groups={[...new Set(all.map((e) => e.muscleGroup))]} onCancel={() => setCreating(false)} onCreated={pick} />
      ) : (
        <>
          <Input autoFocus placeholder={t('searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('searchLabel')} />
          {exercises.isPending ? (
            <Loading />
          ) : (
            <div className="flex flex-col gap-5">
              {groups.map((group) => (
                <section key={group}>
                  <h3 className="mb-1 text-sm font-bold text-muted-foreground">{group}</h3>
                  <ul>
                    {list
                      .filter((e) => e.muscleGroup === group)
                      .map((e) => (
                        <li key={e.id}>
                          <button type="button" className="flex min-h-12 w-full items-center justify-between rounded-xl px-3 text-left hover:bg-muted" onClick={() => pick(e)}>
                            <span className="font-semibold">{e.name}</span>
                            <span className="text-sm text-muted-foreground">{e.custom ? t('yours') : e.equipment}</span>
                          </button>
                        </li>
                      ))}
                  </ul>
                </section>
              ))}
              {list.length === 0 ? <p className="text-muted-foreground">{t('noMatch', { query })}</p> : null}
              {/* Anything missing from the list can be added, and stays in it. */}
              <Button variant="outline" className="self-start" onClick={() => setCreating(true)}>
                <Plus aria-hidden />
                {needle ? t('addNamed', { name: query.trim() }) : t('addOwn')}
              </Button>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}

/** A new exercise of the person's own: what it's called, what it works, and how it's measured. */
function NewExercise({ name: initial, groups, onCancel, onCreated }: { name: string; groups: string[]; onCancel: () => void; onCreated: (exercise: Exercise) => void }) {
  const t = useTranslations('workout');
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial);
  const [group, setGroup] = useState(groups[0] ?? 'Chest');
  const [equipment, setEquipment] = useState<string>('Dumbbell');
  const [kind, setKind] = useState<ExerciseKind>('weight_reps');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ exercise: Exercise }>('/api/exercises', { name: name.trim(), muscleGroup: group, equipment, kind }),
    onSuccess: ({ exercise }) => {
      void queryClient.invalidateQueries({ queryKey: ['exercises'] });
      onCreated(exercise);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError(t('newExerciseName'));
    create.mutate();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <FormField label={t('exerciseName')}>{(id) => <Input id={id} autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t('exerciseNamePlaceholder')} />}</FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label={t('muscleGroup')}>
          {(id) => (
            <NativeSelect id={id} value={group} onChange={(e) => setGroup(e.target.value)}>
              {groups.map((g) => (
                <NativeSelectOption key={g} value={g}>
                  {g}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField label={t('equipment')}>
          {(id) => (
            <NativeSelect id={id} value={equipment} onChange={(e) => setEquipment(e.target.value)}>
              {EQUIPMENT.map((x) => (
                <NativeSelectOption key={x} value={x}>
                  {t(`equipmentNames.${x}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      </div>
      <FormField label={t('measuredBy')}>
        {(id) => (
          <NativeSelect id={id} value={kind} onChange={(e) => setKind(e.target.value as ExerciseKind)}>
            {KINDS.map((k) => (
              <NativeSelectOption key={k} value={k}>
                {t(`kinds.${k}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('back')}
        </Button>
        <BusyButton type="submit" busy={create.isPending}>
          {t('addExerciseButton')}
        </BusyButton>
      </div>
    </form>
  );
}
