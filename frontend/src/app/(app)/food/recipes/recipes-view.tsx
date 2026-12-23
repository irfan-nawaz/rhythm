'use client';

import { useQuery } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { FoodTabs, GroupSwitch, useKitchenGroup } from '@/components/kitchen-kit';
import { EmptyState, ErrorNote, Loading, PageHeader } from '@/components/kit';
import { RecipeSheet } from '@/components/recipe-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, errorMessage, type RecipesResponse } from '@/lib/api';
import { formatDay } from '@/lib/time';

export function RecipesView({ openId, openNew }: { openId: string | null; openNew: boolean }) {
  const t = useTranslations('kitchen.recipes');
  const locale = useLocale();
  const kitchen = useKitchenGroup();
  const group = kitchen.group;
  const recipes = useQuery({
    queryKey: ['kitchen', 'recipes', group?.id],
    queryFn: () => api.get<RecipesResponse>(`/api/groups/${group!.id}/recipes`),
    enabled: !!group,
  });
  const [search, setSearch] = useState('');
  // undefined: closed; null: a new recipe.
  const [open, setOpen] = useState<string | null | undefined>(openId ?? (openNew ? null : undefined));
  // Opened once from the address; take it out so a reload doesn't open it again.
  useEffect(() => {
    if (openId || openNew) window.history.replaceState(null, '', '/food/recipes');
  }, [openId, openNew]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (recipes.data?.recipes ?? []).filter((r) => !q || r.title.toLowerCase().includes(q));
  }, [recipes.data, search]);

  const header = (
    <>
      <PageHeader
        title={t('title')}
        action={
          <Button onClick={() => setOpen(null)} disabled={!group}>
            <Plus aria-hidden />
            {t('add')}
          </Button>
        }
      />
      <FoodTabs />
    </>
  );
  if (kitchen.pending || (group && recipes.isPending)) return (<>{header}<Loading /></>);
  if (kitchen.error) return (<>{header}<ErrorNote message={errorMessage(kitchen.error)} onRetry={kitchen.retry} /></>);
  if (!group) return header;
  if (recipes.isError) return (<>{header}<ErrorNote message={errorMessage(recipes.error)} onRetry={() => recipes.refetch()} /></>);

  const data = recipes.data!;
  const current = data.recipes.find((r) => r.id === open);

  return (
    <>
      {header}
      <GroupSwitch groups={kitchen.groups} value={group.id} onChange={kitchen.select} />
      {data.recipes.length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyDescription', { group: group.name })}>
          <Button onClick={() => setOpen(null)}>
            <Plus aria-hidden />
            {t('addFirst')}
          </Button>
        </EmptyState>
      ) : (
        <>
          {data.recipes.length > 5 ? (
            <div className="relative mb-3">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('search')} aria-label={t('search')} className="pl-9" />
            </div>
          ) : null}
          <ul className="divide-y">
            {list.map((r) => {
              const details = [
                t('serves', { count: r.servings }),
                r.prepMinutes ? t('minutes', { count: r.prepMinutes }) : null,
                r.kcal != null ? t('kcal', { kcal: Math.round(r.kcal) }) : null,
              ].filter(Boolean);
              return (
                <li key={r.id}>
                  <button type="button" onClick={() => setOpen(r.id)} className="flex min-h-16 w-full items-center gap-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
                    <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-2xl">
                      {r.emoji ?? '🍽️'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{r.title}</span>
                      <span className="block truncate text-sm text-muted-foreground">{details.join(', ')}</span>
                    </span>
                    <span className="shrink-0 text-right text-sm">
                      {r.nextDay ? (
                        <>
                          <span className="block text-muted-foreground">{t('next')}</span>
                          <span className="block font-semibold">{formatDay(r.nextDay, locale, 'short')}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">{t('notPlanned')}</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
            {list.length === 0 ? <li className="py-4 text-muted-foreground">{t('noMatch', { query: search.trim() })}</li> : null}
          </ul>
        </>
      )}
      <RecipeSheet
        open={open !== undefined}
        onOpenChange={(o) => !o && setOpen(undefined)}
        groupId={group.id}
        recipeId={open ?? null}
        ingredientNames={data.ingredientNames}
        upcoming={current?.upcoming ?? 0}
      />
    </>
  );
}
