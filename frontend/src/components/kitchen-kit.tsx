'use client';

// Shared pieces of the Food pages: the section tabs, which group's kitchen
// you're looking at, week navigation, amounts like "1½ tbsp", and logging a
// planned meal.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { BusyButton, Segmented, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type Group, type Ingredient, type QuantityPart, type Ticked, type Unit } from '@/lib/api';
import { formatAmount, storedGroup, storeGroup } from '@/lib/kitchen';
import { addDays, formatRange, mondayOf } from '@/lib/time';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/food', key: 'log' },
  { href: '/food/plan', key: 'plan' },
  { href: '/food/recipes', key: 'recipes' },
  { href: '/food/groceries', key: 'groceries' },
] as const;

export function FoodTabs() {
  const t = useTranslations('kitchen.tabs');
  const pathname = usePathname();
  return (
    <nav aria-label={t('label')} className="mb-6 grid grid-cols-4 gap-1 rounded-xl bg-muted p-1">
      {TABS.map(({ href, key }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href ? 'page' : undefined}
          className={cn(
            'flex h-10 items-center justify-center rounded-lg text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring sm:text-base',
            pathname === href ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t(key)}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The group whose kitchen is shown: the one picked last on this device, or
 * the first family group, or Personal. Read after mounting, since storage
 * isn't there when the page is rendered on the server.
 */
export function useKitchenGroup() {
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api.get<{ groups: Group[] }>('/api/groups') });
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  useEffect(() => setChosen(storedGroup()), []);
  const list = groups.data?.groups ?? [];
  const group = chosen === undefined ? null : (list.find((g) => g.id === chosen) ?? list.find((g) => g.kind === 'shared') ?? list[0] ?? null);
  return {
    groups: list,
    group,
    pending: groups.isPending || chosen === undefined,
    error: groups.error,
    retry: () => groups.refetch(),
    select: (id: string) => {
      storeGroup(id);
      setChosen(id);
    },
  };
}

/** Shown only to people in more than one group. */
export function GroupSwitch({ groups, value, onChange }: { groups: Group[]; value: string; onChange: (id: string) => void }) {
  const t = useTranslations('kitchen');
  if (groups.length < 2) return null;
  return (
    <div className="mb-5">
      <Segmented label={t('groupLabel')} value={value} onChange={onChange} options={groups.map((g) => ({ value: g.id, label: g.name }))} />
    </div>
  );
}

/** "‹ 16 Nov – 22 Nov ›", with "This week" or "Next week" under it. */
export function WeekNav({ start, today, onChange, min }: { start: string; today: string; onChange: (start: string) => void; min?: string }) {
  const t = useTranslations('kitchen.week');
  const locale = useLocale();
  const thisWeek = mondayOf(today);
  const relative = start === thisWeek ? t('this') : start === addDays(thisWeek, 7) ? t('next') : start === addDays(thisWeek, -7) ? t('last') : null;
  return (
    <div className="mb-5 flex items-center justify-between gap-2">
      <Button variant="ghost" size="icon" aria-label={t('previous')} disabled={min !== undefined && start <= min} onClick={() => onChange(addDays(start, -7))}>
        <ChevronLeft />
      </Button>
      <p className="text-center">
        <span className="block font-bold">{formatRange(start, addDays(start, 6), locale)}</span>
        <span className="block min-h-5 text-sm text-muted-foreground">{relative}</span>
      </p>
      <Button variant="ghost" size="icon" aria-label={t('following')} onClick={() => onChange(addDays(start, 7))}>
        <ChevronRight />
      </Button>
    </div>
  );
}

/** "250 g", "1½ tbsp", "3 bunches"; a bare number counts pieces: "Onions 5". */
export function useQuantityText() {
  const t = useTranslations('kitchen');
  const locale = useLocale();
  const one = (quantity: number, unit: Unit | null) => {
    const u = unit ?? 'pcs';
    return t(`units.${u}`, { amount: formatAmount(quantity, u, locale), count: quantity <= 1 ? 1 : Math.ceil(quantity) });
  };
  return {
    one,
    parts: (parts: QuantityPart[], toTaste: boolean) => (parts.length ? parts.map((p) => one(p.quantity, p.unit)).join(' + ') : toTaste ? t('asNeeded') : ''),
    ingredient: (i: Ingredient) => (i.quantity == null ? t('toTaste') : one(i.quantity, i.unit)),
  };
}

export function ServingsStepper({ value, onChange, label, min = 1, max = 50 }: { value: number; onChange: (n: number) => void; label: string; min?: number; max?: number }) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-3">
      <Button type="button" variant="outline" size="icon" aria-label={`${label} −1`} disabled={value <= min} onClick={() => onChange(value - 1)}>
        <Minus />
      </Button>
      <output aria-live="polite" className="min-w-8 text-center text-xl font-bold tabular-nums">
        {value}
      </output>
      <Button type="button" variant="outline" size="icon" aria-label={`${label} +1`} disabled={value >= max} onClick={() => onChange(value + 1)}>
        <Plus />
      </Button>
    </div>
  );
}

export interface LoggableMeal {
  id: string;
  title: string;
  emoji: string | null;
  kcal: number;
}

const PORTIONS = ['0.5', '1', '1.5', '2'] as const;

/** "How much did you have?": adds a planned meal to your own food log. */
export function LogMealSheet({ meal, onOpenChange }: { meal: LoggableMeal | null; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations('kitchen.log');
  const locale = useLocale();
  const queryClient = useQueryClient();
  const [portion, setPortion] = useState<(typeof PORTIONS)[number]>('1');
  useEffect(() => {
    if (meal) setPortion('1');
  }, [meal]);
  const log = useMutation({
    mutationFn: () => api.post<{ ticked: Ticked[] }>(`/api/meal-plan/${meal!.id}/log`, { servings: Number(portion) }),
    onSuccess: (data) => {
      const ticked = data.ticked.map((x) => x.title).join(', ');
      toast.success(t('done', { title: meal!.title }), { description: ticked ? t('ticked', { tasks: ticked }) : undefined });
      void queryClient.invalidateQueries({ queryKey: ['kitchen'] });
      void queryClient.invalidateQueries({ queryKey: ['nutrition'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      if (data.ticked.length) void queryClient.invalidateQueries({ queryKey: ['today'] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const kcal = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format((meal?.kcal ?? 0) * Number(portion));
  return (
    <Sheet open={meal !== null} onOpenChange={onOpenChange} title={t('title', { title: meal?.title ?? '' })} description={t('description')}>
      <div className="flex flex-col gap-5">
        <Segmented
          label={t('portion')}
          value={portion}
          onChange={setPortion}
          options={PORTIONS.map((p) => ({ value: p, label: formatAmount(Number(p), 'pcs', locale) }))}
        />
        <p className="text-muted-foreground">{t('preview', { count: Number(portion) <= 1 ? 1 : 2, servings: formatAmount(Number(portion), 'pcs', locale), kcal })}</p>
        <div className="flex justify-end">
          <BusyButton onClick={() => log.mutate()} busy={log.isPending}>
            {t('confirm')}
          </BusyButton>
        </div>
      </div>
    </Sheet>
  );
}
