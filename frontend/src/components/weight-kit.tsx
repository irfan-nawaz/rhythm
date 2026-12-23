'use client';

// Shared pieces for weight: the sheets to log it and set a goal, and how fast
// it's moving in words. Used by the Weight page and the card on Fitness.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { BusyButton, FormField, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, errorMessage, type Ticked, type WeightOverview, type WeightPoint } from '@/lib/api';
import { addDays, formatDay } from '@/lib/time';

// The API's limits (backend/src/domain/weight.ts), to say so while someone types.
const MIN_KG = 20;
const MAX_KG = 400;
const MAX_KG_PER_WEEK = 1;
const LOWEST_BMI = 18.5;

/** "72.5" or "72,5" as a number of kilos, or null if it isn't one. */
function parseKg(text: string): number | null {
  const n = Number(text.trim().replace(',', '.'));
  return text.trim() && Number.isFinite(n) && n >= MIN_KG && n <= MAX_KG ? n : null;
}

/** Everything on screen that shows weight, or a task it ticked off. */
function useRefreshWeight() {
  const queryClient = useQueryClient();
  return () => ['weight', 'dashboard', 'today', 'tasks', 'calendar'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
}

/** "Down 0.3 kg a week", "Steady", or null when there isn't enough to say. */
export function usePaceText() {
  const t = useTranslations('weight');
  const locale = useLocale();
  const one = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return (perWeek: number | null) => {
    if (perWeek === null) return null;
    if (Math.abs(perWeek) < 0.1) return t('steady');
    return perWeek < 0 ? t('down', { kg: one.format(-perWeek) }) : t('up', { kg: one.format(perWeek) });
  };
}

/** A weight in kilos with one decimal place, typed with a dot or a comma. */
function KgInput({ id, value, onChange, required = true, autoFocus = false }: { id: string; value: string; onChange: (value: string) => void; required?: boolean; autoFocus?: boolean }) {
  return (
    <div className="relative">
      <Input id={id} inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} required={required} autoFocus={autoFocus} maxLength={6} className="pr-12 text-lg font-semibold md:text-lg" />
      <span aria-hidden className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-muted-foreground">
        kg
      </span>
    </div>
  );
}

/** Log a day's weight, or change one already logged. */
export function LogWeightSheet({
  open,
  onOpenChange,
  today,
  initialDay = null,
  entries,
  editing = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  today: string;
  /** The day to start with, if it isn't today. */
  initialDay?: string | null;
  entries: WeightPoint[];
  editing?: WeightPoint | null;
}) {
  const t = useTranslations('weight.log');
  const tToday = useTranslations('today');
  const locale = useLocale();
  const refresh = useRefreshWeight();
  const [day, setDay] = useState(today);
  const [kg, setKg] = useState('');
  const [error, setError] = useState<string | null>(null);
  const one = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });

  useEffect(() => {
    if (!open) return;
    setDay(editing?.day ?? (initialDay && initialDay <= today ? initialDay : today));
    setKg(editing ? String(editing.kg) : '');
    setError(null);
  }, [open, editing, initialDay, today]);

  const existing = editing ? null : (entries.find((e) => e.day === day) ?? null);

  const save = useMutation({
    mutationFn: (value: number) => api.put<{ entry: WeightPoint; ticked: Ticked[] }>(`/api/weight/entries/${day}`, { kg: value }),
    onSuccess: ({ entry, ticked }) => {
      toast.success(t('saved', { kg: one.format(entry.kg) }), ticked.length > 0 ? { description: tToday('tickedOff', { titles: ticked.map((x) => x.title).join(', ') }) } : undefined);
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/weight/entries/${editing!.day}`),
    onSuccess: () => {
      toast.success(t('deleted'));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = parseKg(kg);
    if (value === null) return setError(t('invalid', { min: MIN_KG, max: MAX_KG }));
    setError(null);
    save.mutate(value);
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={editing ? formatDay(editing.day, locale) : t('title')} description={editing ? undefined : t('description')}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <div className={editing ? undefined : 'grid grid-cols-2 gap-3'}>
          <FormField label={t('weight')} error={error}>
            {(id) => <KgInput id={id} value={kg} onChange={setKg} autoFocus />}
          </FormField>
          {editing ? null : (
            <FormField label={t('day')} hint={existing ? t('replaces', { kg: one.format(existing.kg) }) : undefined}>
              {(id) => <Input id={id} type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} required />}
            </FormField>
          )}
        </div>
        <div className="flex items-center justify-between gap-3">
          {editing ? (
            <BusyButton type="button" variant="ghost" className="text-destructive" busy={remove.isPending} onClick={() => remove.mutate()}>
              {t('delete')}
            </BusyButton>
          ) : (
            <span />
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * Set or change the goal. It says what's healthy while you type, and the API
 * checks again: not below the lowest weight for your height, and no faster than
 * a kilo a week.
 */
export function WeightGoalSheet({ open, onOpenChange, weight }: { open: boolean; onOpenChange: (open: boolean) => void; weight: WeightOverview }) {
  const t = useTranslations('weight.goalSheet');
  const locale = useLocale();
  const refresh = useRefreshWeight();
  const [target, setTarget] = useState('');
  const [height, setHeight] = useState('');
  const [day, setDay] = useState('');
  const [error, setError] = useState<string | null>(null);
  const one = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });

  useEffect(() => {
    if (!open) return;
    setTarget(weight.goal ? String(weight.goal.targetKg) : '');
    setHeight(weight.heightCm ? String(weight.heightCm) : '');
    setDay(weight.goal?.targetDay ?? '');
    setError(null);
  }, [open, weight]);

  const now = weight.trendKg ?? 0;
  const targetKg = parseKg(target);
  const losing = targetKg !== null && targetKg < now;
  const heightCm = Number(height);
  const lowest = losing && heightCm >= 100 && heightCm <= 250 ? Math.ceil(LOWEST_BMI * (heightCm / 100) ** 2 * 10) / 10 : null;
  const earliest = targetKg !== null ? addDays(weight.today, Math.max(1, Math.ceil((Math.abs(targetKg - now) / MAX_KG_PER_WEEK) * 7))) : null;

  const save = useMutation({
    mutationFn: () => api.put('/api/weight/goal', { targetKg, targetDay: day || null, heightCm: height ? heightCm : null }),
    onSuccess: () => {
      toast.success(t('saved'));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/api/weight/goal'),
    onSuccess: () => {
      toast.success(t('removed'));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (targetKg === null) return setError(t('invalid', { min: MIN_KG, max: MAX_KG }));
    setError(null);
    save.mutate();
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('title')} description={t('now', { kg: one.format(now) })}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <FormField
          label={t('target')}
          hint={lowest !== null ? t('lowest', { kg: one.format(lowest) }) : undefined}
          error={lowest !== null && targetKg! < lowest ? t('lowest', { kg: one.format(lowest) }) : null}
        >
          {(id) => <KgInput id={id} value={target} onChange={setTarget} autoFocus />}
        </FormField>
        {losing || height ? (
          <FormField label={t('height')} hint={t('heightHint')}>
            {(id) => (
              <div className="relative">
                <Input id={id} type="number" inputMode="numeric" min={100} max={250} required={losing} value={height} onChange={(e) => setHeight(e.target.value)} className="pr-12" />
                <span aria-hidden className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-muted-foreground">
                  cm
                </span>
              </div>
            )}
          </FormField>
        ) : null}
        <FormField label={t('day')} hint={earliest ? t('earliest', { date: formatDay(earliest, locale, 'short') }) : t('dayHint')}>
          {(id) => <Input id={id} type="date" value={day} min={earliest ?? undefined} onChange={(e) => setDay(e.target.value)} />}
        </FormField>
        <p className="text-sm text-muted-foreground">{t('adults')}</p>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          {weight.goal ? (
            <BusyButton type="button" variant="ghost" className="text-destructive" busy={remove.isPending} onClick={() => remove.mutate()}>
              {t('remove')}
            </BusyButton>
          ) : (
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}
