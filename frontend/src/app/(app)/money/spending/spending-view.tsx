'use client';

import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { EmptyState, ErrorNote, Loading, Meter, PageHeader } from '@/components/kit';
import { useMe } from '@/components/me';
import { MoneyTabs, useMoneyFormat } from '@/components/money-kit';
import { BudgetSheet, EntrySheet } from '@/components/money-sheets';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { EXPENSE_CATEGORIES, api, errorMessage, type ExpenseCategory, type MoneyEntriesResponse, type MoneyEntry } from '@/lib/api';
import { CATEGORY_EMOJI } from '@/lib/money';
import { addMonths, formatDay, formatMonth, nowIn } from '@/lib/time';
import { cn } from '@/lib/utils';

/** A month of spending and income, by category against budgets, then day by day. */
export function SpendingView({ initialMonth, entryId }: { initialMonth: string | null; entryId: string | null }) {
  const t = useTranslations('money.spending');
  const tc = useTranslations('money.categories');
  const locale = useLocale();
  const me = useMe();
  const today = nowIn(me.timezone).date;
  const [month, setMonth] = useState(initialMonth ?? today.slice(0, 7));
  const entries = useQuery({
    queryKey: ['money', 'entries', month],
    queryFn: () => api.get<MoneyEntriesResponse>(`/api/money/entries?month=${month}`),
  });
  const { money } = useMoneyFormat(entries.data?.currency);
  // undefined: closed; null: a new entry.
  const [editing, setEditing] = useState<MoneyEntry | null | undefined>(undefined);
  const [budgetFor, setBudgetFor] = useState<ExpenseCategory | null>(null);

  // Opened from "Change" after paying a bill: edit that entry, once.
  useEffect(() => {
    if (!entryId || !entries.data) return;
    const found = entries.data.entries.find((e) => e.id === entryId);
    if (found) setEditing(found);
    window.history.replaceState(null, '', '/money/spending');
  }, [entryId, entries.data]);

  const header = (
    <>
      <PageHeader
        title={t('title')}
        action={
          <Button onClick={() => setEditing(null)} disabled={!entries.data}>
            <Plus aria-hidden />
            {t('add')}
          </Button>
        }
      />
      <MoneyTabs />
      <div className="mb-4 flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-xl font-bold">{formatMonth(`${month}-01`, locale)}</h2>
        <Button variant="ghost" size="icon" aria-label={t('previousMonth')} onClick={() => setMonth(addMonths(`${month}-01`, -1).slice(0, 7))}>
          <ChevronLeft aria-hidden />
        </Button>
        <Button variant="ghost" size="icon" aria-label={t('nextMonth')} disabled={month >= today.slice(0, 7)} onClick={() => setMonth(addMonths(`${month}-01`, 1).slice(0, 7))}>
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </>
  );
  if (entries.isPending) return (<>{header}<Loading /></>);
  if (entries.isError) return (<>{header}<ErrorNote message={errorMessage(entries.error)} onRetry={() => entries.refetch()} /></>);

  const data = entries.data;
  const expenses = data.entries.filter((e) => e.kind === 'expense');
  const spent = expenses.filter((e) => e.category !== 'saving').reduce((sum, e) => sum + e.amount, 0);
  const saved = expenses.filter((e) => e.category === 'saving').reduce((sum, e) => sum + e.amount, 0);
  const received = data.entries.filter((e) => e.kind === 'income').reduce((sum, e) => sum + e.amount, 0);
  const limits = new Map(data.budgets.map((b) => [b.category, b.monthlyLimit]));
  const byCategory = EXPENSE_CATEGORIES.filter((c) => c !== 'saving')
    .map((category) => ({ category, spent: expenses.filter((e) => e.category === category).reduce((sum, e) => sum + e.amount, 0), budget: limits.get(category) ?? null }))
    .filter((c) => c.spent > 0 || c.budget !== null)
    .sort((a, b) => b.spent - a.spent);
  const days = [...new Set(data.entries.map((e) => e.spentOn))];

  return (
    <>
      {header}
      <dl className="grid grid-cols-3 gap-2">
        {(
          [
            ['spent', spent],
            ['saved', saved],
            ['received', received],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="rounded-2xl bg-muted px-3 py-2">
            <dt className="text-sm text-muted-foreground">{t(key)}</dt>
            <dd className="text-lg font-bold tabular-nums">{money(value)}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="by-category" className="mt-8">
        <h2 id="by-category" className="mb-1 text-lg font-bold">
          {t('byCategory')}
        </h2>
        <p className="mb-3 text-sm text-muted-foreground">{t('budgetIntro')}</p>
        {byCategory.length === 0 ? (
          <p className="text-muted-foreground">{t('nothingSpent')}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {byCategory.map((c) => {
              const over = c.budget !== null && c.spent > c.budget;
              return (
                <li key={c.category}>
                  <button
                    type="button"
                    onClick={() => setBudgetFor(c.category)}
                    aria-label={t('budgetFor', { category: tc(c.category) })}
                    className="flex w-full flex-col gap-1 rounded-xl px-2 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
                  >
                    <span className="flex w-full items-baseline justify-between gap-3">
                      <span className="truncate font-semibold">
                        <span aria-hidden>{CATEGORY_EMOJI[c.category]} </span>
                        {tc(c.category)}
                      </span>
                      <span className="shrink-0 text-sm tabular-nums">
                        {c.budget !== null ? t('ofBudget', { spent: money(c.spent), budget: money(c.budget) }) : money(c.spent)}
                      </span>
                    </span>
                    {c.budget !== null ? (
                      <span className="w-full">
                        <Meter value={c.spent} goal={c.budget} color={over ? 'var(--late)' : 'var(--done)'} label={t('ofBudget', { spent: money(c.spent), budget: money(c.budget) })} />
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">{t('setBudget')}</span>
                    )}
                    {over ? <span className="text-sm font-semibold text-late-ink">{t('over', { amount: money(c.spent - c.budget!) })}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {/* Budgets for categories with no spending yet. */}
        <div className="mt-3 flex items-center gap-2">
          <label htmlFor="new-budget" className="text-sm font-semibold">
            {t('addBudget')}
          </label>
          <NativeSelect id="new-budget" value="" onChange={(e) => e.target.value && setBudgetFor(e.target.value as ExpenseCategory)} className="w-auto">
            <NativeSelectOption value="">{t('pickCategory')}</NativeSelectOption>
            {EXPENSE_CATEGORIES.filter((c) => c !== 'saving' && !limits.has(c)).map((c) => (
              <NativeSelectOption key={c} value={c}>
                {tc(c)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </section>

      <section aria-labelledby="entries" className="mt-8">
        <h2 id="entries" className="mb-2 text-lg font-bold">
          {t('entries')}
        </h2>
        {data.entries.length === 0 ? (
          <EmptyState title={t('empty')} />
        ) : (
          days.map((day) => (
            <div key={day} className="mb-4">
              <h3 className="mb-1 text-sm font-semibold text-muted-foreground">{formatDay(day, locale, 'short')}</h3>
              <ul className="divide-y">
                {data.entries
                  .filter((e) => e.spentOn === day)
                  .map((e) => (
                    <li key={e.id}>
                      <button type="button" onClick={() => setEditing(e)} className="flex min-h-14 w-full items-center gap-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
                        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-lg">
                          {CATEGORY_EMOJI[e.category]}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold">{e.note || tc(e.category)}</span>
                          <span className="block truncate text-sm text-muted-foreground">
                            {[e.note ? tc(e.category) : null, e.accountName, e.taskId ? t('fromBillShort') : null].filter(Boolean).join(', ')}
                          </span>
                        </span>
                        <span className={cn('shrink-0 font-bold tabular-nums', e.kind === 'income' && 'text-done')}>
                          {e.kind === 'income' ? '+' : ''}
                          {money(e.amount)}
                        </span>
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          ))
        )}
      </section>

      <EntrySheet
        open={editing !== undefined}
        onOpenChange={(o) => !o && setEditing(undefined)}
        entry={editing ?? null}
        accounts={data.accounts}
        mainAccountId={data.mainAccountId}
        currency={data.currency}
        today={today}
      />
      <BudgetSheet open={budgetFor !== null} onOpenChange={(o) => !o && setBudgetFor(null)} category={budgetFor} current={budgetFor ? (limits.get(budgetFor) ?? null) : null} currency={data.currency} />
    </>
  );
}
