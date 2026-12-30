'use client';

import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState, ErrorNote, Loading, PageHeader } from '@/components/kit';
import { MoneyTabs, useMoneyFormat } from '@/components/money-kit';
import { IncomeSheet } from '@/components/money-sheets';
import { useScheduleText } from '@/components/schedule-text';
import { TaskEditor } from '@/components/task-editor';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type Group, type MoneyAccountsResponse, type MoneyBill, type MoneyBillsResponse, type MoneyIncome, type Task } from '@/lib/api';
import { formatDayMonth } from '@/lib/time';
import { cn } from '@/lib/utils';

/**
 * Bills are tasks with an amount: they're on Today on their day, remind
 * like any task and stay until paid. Income is listed so the forecast
 * knows when money comes in.
 */
export default function BillsPage() {
  const t = useTranslations('money.bills');
  const ti = useTranslations('money.income');
  const locale = useLocale();
  const scheduleText = useScheduleText();
  const bills = useQuery({ queryKey: ['money', 'bills'], queryFn: () => api.get<MoneyBillsResponse>('/api/money/bills') });
  const accounts = useQuery({ queryKey: ['money', 'accounts'], queryFn: () => api.get<MoneyAccountsResponse>('/api/money/accounts') });
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: () => api.get<{ tasks: Task[] }>('/api/tasks') });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api.get<{ groups: Group[] }>('/api/groups') });
  const { money, whole } = useMoneyFormat(bills.data?.currency);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  // undefined: closed; null: new income.
  const [income, setIncome] = useState<MoneyIncome | null | undefined>(undefined);

  const header = (
    <>
      <PageHeader
        title={t('title')}
        action={
          <Button
            onClick={() => {
              setEditingTask(null);
              setEditorOpen(true);
            }}
            disabled={!groups.data}
          >
            <Plus aria-hidden />
            {t('add')}
          </Button>
        }
      />
      <MoneyTabs />
    </>
  );
  const pending = bills.isPending || accounts.isPending || tasks.isPending || groups.isPending;
  if (pending) return (<>{header}<Loading /></>);
  const failed = [bills, accounts, tasks, groups].find((q) => q.isError);
  if (failed) return (<>{header}<ErrorNote message={errorMessage(failed.error)} onRetry={() => failed.refetch()} /></>);

  const data = bills.data!;
  const perMonth = data.bills.reduce((sum, b) => sum + b.perMonth, 0);
  const incomePerMonth = data.income.reduce((sum, i) => sum + i.perMonth, 0);
  const accountList = accounts.data!.accounts.filter((a) => !a.archived).map((a) => ({ id: a.id, name: a.name, spendable: a.spendable }));
  const openBill = (bill: MoneyBill) => {
    setEditingTask(tasks.data!.tasks.find((task) => task.id === bill.id) ?? null);
    setEditorOpen(true);
  };

  return (
    <>
      {header}
      <dl className="grid grid-cols-2 gap-2">
        <div className="rounded-2xl bg-muted px-3 py-2">
          <dt className="text-sm text-muted-foreground">{t('perMonthLabel')}</dt>
          <dd className="text-lg font-bold tabular-nums">{whole(perMonth)}</dd>
        </div>
        <div className="rounded-2xl bg-muted px-3 py-2">
          <dt className="text-sm text-muted-foreground">{t('incomePerMonthLabel')}</dt>
          <dd className="text-lg font-bold tabular-nums">{whole(incomePerMonth)}</dd>
        </div>
      </dl>

      <section aria-labelledby="bills" className="mt-8">
        <h2 id="bills" className="mb-2 text-lg font-bold">
          {t('listTitle')}
        </h2>
        {data.bills.length === 0 ? (
          <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} />
        ) : (
          <ul className="divide-y">
            {data.bills.map((b) => {
              const overdue = b.next !== null && b.next < data.today;
              const details = [scheduleText(b), b.groupKind === 'shared' ? b.groupName : null, b.assigneeName].filter(Boolean).join(', ');
              return (
                <li key={b.id}>
                  <button type="button" onClick={() => openBill(b)} className="flex min-h-16 w-full items-center gap-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
                    <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-xl">
                      {b.emoji ?? '🧾'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{b.title}</span>
                      <span className="block truncate text-sm text-muted-foreground">{details}</span>
                      <span className={cn('block text-sm', overdue ? 'font-semibold text-late-ink' : 'text-muted-foreground')}>
                        {b.next === null ? t('nothingDue') : overdue ? t('overdue', { date: formatDayMonth(b.next, locale) }) : t('next', { date: formatDayMonth(b.next, locale) })}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block font-bold tabular-nums">{money(b.amount)}</span>
                      {b.perMonth > 0 && b.perMonth !== b.amount ? <span className="block text-xs text-muted-foreground">{t('aMonth', { amount: whole(b.perMonth) })}</span> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="income" className="mt-10">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 id="income" className="text-lg font-bold">
            {ti('title')}
          </h2>
          <Button variant="outline" size="sm" onClick={() => setIncome(null)}>
            <Plus aria-hidden />
            {ti('add')}
          </Button>
        </div>
        {data.income.length === 0 ? (
          <p className="text-muted-foreground">{ti('empty')}</p>
        ) : (
          <ul className="divide-y">
            {data.income.map((i) => (
              <li key={i.id}>
                <button type="button" onClick={() => setIncome(i)} className="flex min-h-14 w-full items-center gap-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{i.name}</span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {[ti(`schedules.${i.scheduleType}`), i.next ? t('next', { date: formatDayMonth(i.next, locale) }) : null].filter(Boolean).join(', ')}
                    </span>
                  </span>
                  <span className="shrink-0 font-bold text-done tabular-nums">+{money(i.amount)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <TaskEditor open={editorOpen} onOpenChange={setEditorOpen} task={editingTask} groups={groups.data!.groups} bill />
      <IncomeSheet open={income !== undefined} onOpenChange={(o) => !o && setIncome(undefined)} income={income ?? null} accounts={accountList} currency={data.currency} today={data.today} />
    </>
  );
}
