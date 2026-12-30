'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ServingsStepper } from '@/components/kitchen-kit';
import { BusyButton, FormField, Segmented, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, errorMessage, type Meal, type PlanEntry, type RecipesResponse } from '@/lib/api';
import { MEALS, weekdayShort } from '@/lib/kitchen';
import { addDays, formatDay } from '@/lib/time';
import { cn } from '@/lib/utils';

/**
 * Plan a meal, or change one: which day, which meal, a recipe (or just a
 * note like "Eating out"), and how many people are eating.
 */
export function MealSheet({
  open,
  onOpenChange,
  groupId,
  weekStart,
  entry,
  preset,
  people,
  onLog,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupId: string;
  weekStart: string;
  entry: PlanEntry | null;
  preset: { day: string; meal: Meal };
  /** How many usually eat: the group's size. */
  people: number;
  /** Set when the meal can be logged now (it's today or past, with calories). */
  onLog?: () => void;
}) {
  const t = useTranslations('kitchen.mealSheet');
  const tm = useTranslations('food.meals');
  const locale = useLocale();
  const queryClient = useQueryClient();
  const recipes = useQuery({
    queryKey: ['kitchen', 'recipes', groupId],
    queryFn: () => api.get<RecipesResponse>(`/api/groups/${groupId}/recipes`),
    enabled: open,
  });
  const [day, setDay] = useState(preset.day);
  const [meal, setMeal] = useState<Meal>(preset.meal);
  const [kind, setKind] = useState<'recipe' | 'note'>('recipe');
  const [recipeId, setRecipeId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [servings, setServings] = useState(people);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDay(entry?.day ?? preset.day);
    setMeal(entry?.meal ?? preset.meal);
    setKind(entry && !entry.recipe ? 'note' : 'recipe');
    setRecipeId(entry?.recipe?.id ?? null);
    setNote(entry?.note ?? '');
    setServings(entry?.servings ?? Math.max(1, people));
    setSearch('');
    setError(null);
  }, [open, entry, preset.day, preset.meal, people]);

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (recipes.data?.recipes ?? []).filter((r) => !q || r.title.toLowerCase().includes(q));
  }, [recipes.data, search]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['kitchen'] });
  const save = useMutation({
    mutationFn: () => {
      const body = { day, meal, servings, recipeId: kind === 'recipe' ? recipeId : null, note: kind === 'note' ? note.trim() : null };
      return entry ? api.patch(`/api/meal-plan/${entry.id}`, body) : api.post(`/api/groups/${groupId}/meal-plan`, body);
    },
    onSuccess: () => {
      toast.success(entry ? t('saved') : t('added'));
      void refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/meal-plan/${entry!.id}`),
    onSuccess: () => {
      toast.success(t('removed'));
      void refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (kind === 'recipe' && !recipeId) return setError(t('pickRecipe'));
    if (kind === 'note' && !note.trim()) return setError(t('writeNote'));
    save.mutate();
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={entry ? t('editTitle') : t('addTitle')}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <fieldset>
          <legend className="mb-2 font-semibold">{t('day')}</legend>
          <div className="grid grid-cols-7 gap-1">
            {days.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={d === day}
                aria-label={formatDay(d, locale)}
                onClick={() => setDay(d)}
                className={cn(
                  'flex h-14 flex-col items-center justify-center rounded-xl border text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring',
                  d === day ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
                )}
              >
                <span className="text-xs">{weekdayShort(d, locale)}</span>
                <span className="font-bold tabular-nums">{Number(d.slice(8))}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <Segmented label={t('meal')} value={meal} onChange={setMeal} options={MEALS.map((m) => ({ value: m, label: tm(m) }))} />

        <Segmented
          label={t('what')}
          value={kind}
          onChange={setKind}
          options={[
            { value: 'recipe', label: t('kindRecipe') },
            { value: 'note', label: t('kindNote') },
          ]}
        />

        {kind === 'recipe' ? (
          recipes.isPending ? (
            <p className="text-muted-foreground">{t('loadingRecipes')}</p>
          ) : (recipes.data?.recipes.length ?? 0) === 0 ? (
            <div className="rounded-2xl bg-muted p-4">
              <p className="font-semibold">{t('noRecipes')}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t('noRecipesHint')}</p>
              <Button asChild variant="outline" size="sm" className="mt-3">
                <Link href="/food/recipes?new=1">{t('newRecipe')}</Link>
              </Button>
            </div>
          ) : (
            <fieldset className="flex flex-col gap-2">
              <legend className="sr-only">{t('recipe')}</legend>
              {(recipes.data?.recipes.length ?? 0) > 6 ? (
                <div className="relative">
                  <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('searchRecipes')} aria-label={t('searchRecipes')} className="pl-9" />
                </div>
              ) : null}
              <ul className="max-h-64 divide-y overflow-y-auto rounded-2xl border">
                {list.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      aria-pressed={r.id === recipeId}
                      onClick={() => setRecipeId(r.id)}
                      className={cn('flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset', r.id === recipeId ? 'bg-primary/10' : 'hover:bg-muted')}
                    >
                      <span aria-hidden className="text-xl">
                        {r.emoji ?? '🍽️'}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{r.title}</span>
                        <span className="block text-sm text-muted-foreground">{t('serves', { count: r.servings })}</span>
                      </span>
                      <span aria-hidden className={cn('size-5 shrink-0 rounded-full border-2', r.id === recipeId ? 'border-primary bg-primary shadow-[inset_0_0_0_3px_var(--background)]' : 'border-muted-foreground/40')} />
                    </button>
                  </li>
                ))}
                {list.length === 0 ? <li className="px-3 py-3 text-muted-foreground">{t('noMatch')}</li> : null}
              </ul>
            </fieldset>
          )
        ) : (
          <FormField label={t('note')}>{(id) => <Input id={id} value={note} maxLength={80} onChange={(e) => setNote(e.target.value)} placeholder={t('notePlaceholder')} />}</FormField>
        )}

        <div className="flex items-center justify-between gap-4">
          <span>
            <span className="block font-semibold">{t('servings')}</span>
            <span className="block text-sm text-muted-foreground">{t('servingsHint')}</span>
          </span>
          <ServingsStepper value={servings} onChange={setServings} label={t('servings')} />
        </div>

        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          {entry ? (
            <BusyButton type="button" variant="ghost" className="text-destructive" onClick={() => remove.mutate()} busy={remove.isPending}>
              {t('remove')}
            </BusyButton>
          ) : (
            <span />
          )}
          <span className="flex gap-2">
            {entry && onLog && !entry.logged ? (
              <Button type="button" variant="outline" onClick={onLog}>
                {t('logIt')}
              </Button>
            ) : null}
            <BusyButton type="submit" busy={save.isPending}>
              {entry ? t('save') : t('add')}
            </BusyButton>
          </span>
        </div>
      </form>
    </Sheet>
  );
}
