'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Copy, Plus, ShoppingBasket } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { FoodTabs, GroupSwitch, LogMealSheet, WeekNav, useKitchenGroup, useQuantityText, type LoggableMeal } from '@/components/kitchen-kit';
import { BusyButton, EmptyState, ErrorNote, Loading, PageHeader } from '@/components/kit';
import { useMe } from '@/components/me';
import { MealSheet } from '@/components/meal-sheet';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type Meal, type PlanEntry, type PlanResponse, type PrepItem } from '@/lib/api';
import { weekdayShort } from '@/lib/kitchen';
import { addDays, formatDay, formatDuration, mondayOf, nowIn } from '@/lib/time';
import { cn } from '@/lib/utils';

/** The meal most likely being planned right now. */
function nextMeal(hour: number): Meal {
  if (hour < 10) return 'breakfast';
  if (hour < 15) return 'lunch';
  return 'dinner';
}

export function PlanView({ initialWeek }: { initialWeek: string | null }) {
  const t = useTranslations('kitchen.plan');
  const tk = useTranslations('kitchen');
  const locale = useLocale();
  const me = useMe();
  const kitchen = useKitchenGroup();
  const [week, setWeek] = useState<string | null>(initialWeek ? mondayOf(initialWeek) : null);
  const group = kitchen.group;
  const plan = useQuery({
    queryKey: ['kitchen', 'plan', group?.id, week ?? 'current'],
    queryFn: () => api.get<PlanResponse>(`/api/groups/${group!.id}/meal-plan${week ? `?week=${week}` : ''}`),
    enabled: !!group,
  });
  // undefined: closed; null: a new meal.
  const [editing, setEditing] = useState<PlanEntry | null | undefined>(undefined);
  const [preset, setPreset] = useState<{ day: string; meal: Meal }>({ day: nowIn(me.timezone).date, meal: 'dinner' });
  const [logging, setLogging] = useState<LoggableMeal | null>(null);

  const changeWeek = (start: string) => {
    setWeek(start);
    window.history.replaceState(null, '', `/food/plan?week=${start}`);
  };
  const addMeal = (day: string, meal?: Meal) => {
    setPreset({ day, meal: meal ?? nextMeal(nowIn(me.timezone).hour) });
    setEditing(null);
  };

  const header = (action?: ReactNode) => (
    <>
      <PageHeader title={t('title')} action={action} />
      <FoodTabs />
    </>
  );
  if (kitchen.pending || (group && plan.isPending)) return (<>{header()}<Loading /></>);
  if (kitchen.error) return (<>{header()}<ErrorNote message={errorMessage(kitchen.error)} onRetry={kitchen.retry} /></>);
  if (!group) return header();
  if (plan.isError) return (<>{header()}<ErrorNote message={errorMessage(plan.error)} onRetry={() => plan.refetch()} /></>);

  const data = plan.data!;
  const { start, today } = data.week;
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const canLog = (e: PlanEntry) => e.day <= today && !e.logged && e.recipe?.kcal != null;
  // Only today's meals get a Log button in the list; an earlier one can be logged from its sheet.
  const quickLog = (e: PlanEntry) => e.day === today && canLog(e);
  const toLoggable = (e: PlanEntry): LoggableMeal => ({ id: e.id, title: e.recipe!.title, emoji: e.recipe!.emoji, kcal: e.recipe!.kcal! });

  return (
    <>
      {header(
        <Button onClick={() => addMeal(today >= start && today <= addDays(start, 6) ? today : start)}>
          <Plus aria-hidden />
          {t('add')}
        </Button>,
      )}
      <GroupSwitch groups={kitchen.groups} value={group.id} onChange={kitchen.select} />
      <WeekNav start={start} today={today} onChange={changeWeek} />

      {data.entries.length === 0 ? (
        <EmptyWeek groupId={group.id} start={start} previous={data.previousWeekCount} onAdd={() => addMeal(today >= start ? today : start)} />
      ) : (
        <PrepPanel prep={data.prep} from={data.week.from} start={start} />
      )}

      <div className="mt-8 flex flex-col gap-6">
        {days.map((day) => {
          const entries = data.entries.filter((e) => e.day === day);
          const isToday = day === today;
          return (
            <section key={day} aria-labelledby={`day-${day}`}>
              <div className="flex items-center justify-between gap-3 border-b pb-1">
                <h2 id={`day-${day}`} className={cn('font-bold', day < today && 'text-muted-foreground')}>
                  {formatDay(day, locale, 'short')}
                  {isToday ? <span className="ml-2 rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">{tk('today')}</span> : null}
                </h2>
                <Button variant="ghost" size="icon" aria-label={t('addOn', { day: formatDay(day, locale) })} onClick={() => addMeal(day)}>
                  <Plus />
                </Button>
              </div>
              {entries.length > 0 ? (
                <ul className="divide-y">
                  {entries.map((e) => (
                    <li key={e.id} className="flex items-center gap-2">
                      <button type="button" onClick={() => setEditing(e)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
                        <span className="w-20 shrink-0 text-sm text-muted-foreground">{tk(`mealNames.${e.meal}`)}</span>
                        <span aria-hidden className="text-xl">
                          {e.recipe ? (e.recipe.emoji ?? '🍽️') : '📝'}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={cn('block truncate', e.recipe ? 'font-semibold' : 'text-muted-foreground italic')}>{e.recipe ? e.recipe.title : e.note}</span>
                          {e.recipe ? <span className="block text-sm text-muted-foreground">{t('people', { count: e.servings })}</span> : null}
                        </span>
                      </button>
                      {e.logged ? (
                        <span className="flex shrink-0 items-center gap-1 text-sm font-semibold text-done">
                          <Check aria-hidden className="size-4" />
                          {t('logged')}
                        </span>
                      ) : quickLog(e) ? (
                        <Button variant="secondary" size="sm" className="shrink-0" onClick={() => setLogging(toLoggable(e))}>
                          {t('log')}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          );
        })}
      </div>

      {data.entries.length > 0 && data.entries.length < data.previousWeekCount ? <CopyWeek groupId={group.id} start={start} previous={data.previousWeekCount} quiet /> : null}

      <MealSheet
        open={editing !== undefined}
        onOpenChange={(open) => !open && setEditing(undefined)}
        groupId={group.id}
        weekStart={start}
        entry={editing ?? null}
        preset={preset}
        people={group.memberCount}
        onLog={
          editing && canLog(editing)
            ? () => {
                setLogging(toLoggable(editing));
                setEditing(undefined);
              }
            : undefined
        }
      />
      <LogMealSheet meal={logging} onOpenChange={(open) => !open && setLogging(null)} />
    </>
  );
}

function EmptyWeek({ groupId, start, previous, onAdd }: { groupId: string; start: string; previous: number; onAdd: () => void }) {
  const t = useTranslations('kitchen.plan');
  return (
    <EmptyState title={t('emptyTitle')} description={t('emptyDescription')}>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={onAdd}>
          <Plus aria-hidden />
          {t('add')}
        </Button>
        {previous > 0 ? <CopyWeek groupId={groupId} start={start} previous={previous} /> : null}
      </div>
    </EmptyState>
  );
}

/** "Repeat last week": copies last week's meals in, skipping any already planned. */
function CopyWeek({ groupId, start, previous, quiet }: { groupId: string; start: string; previous: number; quiet?: boolean }) {
  const t = useTranslations('kitchen.plan');
  const queryClient = useQueryClient();
  const copy = useMutation({
    mutationFn: () => api.post<{ copied: number }>(`/api/groups/${groupId}/meal-plan/copy`, { from: addDays(start, -7), to: start }),
    onSuccess: ({ copied }) => {
      toast.success(copied > 0 ? t('copied', { count: copied }) : t('copiedNone'));
      void queryClient.invalidateQueries({ queryKey: ['kitchen'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const button = (
    <BusyButton variant={quiet ? 'ghost' : 'outline'} onClick={() => copy.mutate()} busy={copy.isPending}>
      <Copy aria-hidden />
      {t('copy', { count: previous })}
    </BusyButton>
  );
  return quiet ? <div className="mt-8 flex justify-center">{button}</div> : button;
}

/** Enough to see the week's cooking at a glance; the rest are a tap away. */
const PREP_ROWS = 4;

/**
 * What to cook on prep day: each recipe once, for all the servings it's
 * planned for, with its ingredients scaled to match.
 */
function PrepPanel({ prep, from, start }: { prep: PrepItem[]; from: string; start: string }) {
  const t = useTranslations('kitchen.prep');
  const tk = useTranslations('kitchen');
  const locale = useLocale();
  const quantity = useQuantityText();
  const [all, setAll] = useState(false);
  if (prep.length === 0) return null;
  const shown = all ? prep : prep.slice(0, PREP_ROWS);
  const servings = prep.reduce((sum, p) => sum + p.servings, 0);
  const minutes = prep.reduce((sum, p) => sum + (p.prepMinutes ?? 0), 0);
  return (
    <section aria-labelledby="prep" className="rounded-3xl bg-muted p-5">
      <h2 id="prep" className="text-lg font-bold">
        {t('title')}
      </h2>
      <p className="text-sm text-muted-foreground">
        {[t('summary', { recipes: prep.length, servings }), minutes > 0 ? t('time', { time: formatDuration(minutes * 60) }) : null, from > start ? t('fromToday') : null].filter(Boolean).join('. ')}
      </p>
      <ul className="mt-3 divide-y divide-foreground/10">
        {shown.map((p) => (
          <li key={p.recipeId}>
            <details className="group">
              <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <span aria-hidden className="text-xl">
                  {p.emoji ?? '🍽️'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">
                    {p.title}
                    <span className="ml-2 font-normal text-muted-foreground">{t('servings', { count: p.servings })}</span>
                  </span>
                  <span className="block text-sm text-muted-foreground">{p.meals.map((m) => t('slot', { day: weekdayShort(m.day, locale), meal: tk(`mealWords.${m.meal}`) })).join(', ')}</span>
                </span>
                <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              {p.ingredients.length === 0 ? (
                <p className="pb-3 pl-9 text-sm text-muted-foreground">{t('noIngredients')}</p>
              ) : (
                <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 pb-3 pl-9 text-sm">
                  {p.ingredients.map((i, index) => (
                    <div key={`${i.name}-${index}`} className="contents">
                      <dt>{i.name}</dt>
                      <dd className="text-right tabular-nums">{quantity.ingredient(i)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </details>
          </li>
        ))}
      </ul>
      {shown.length < prep.length ? (
        <Button variant="ghost" size="sm" className="mt-1 -ml-2" onClick={() => setAll(true)}>
          {t('more', { count: prep.length - shown.length })}
        </Button>
      ) : null}
      <Button asChild variant="secondary" className="mt-4 flex w-fit bg-background">
        <Link href={`/food/groceries?week=${start}`}>
          <ShoppingBasket aria-hidden />
          {t('shoppingList')}
        </Link>
      </Button>
    </section>
  );
}
