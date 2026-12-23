'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { TrendLine } from '@/components/charts';
import { BusyButton, ErrorNote, Loading, Meter, PageHeader } from '@/components/kit';
import { ForecastChart, MoneyTabs, useMoneyFormat } from '@/components/money-kit';
import { EntrySheet, GoalSheet } from '@/components/money-sheets';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type MoneyGoal, type MoneyOverview } from '@/lib/api';
import { CATEGORY_EMOJI } from '@/lib/money';
import { formatDay, formatDayMonth, formatMonth } from '@/lib/time';
import { cn } from '@/lib/utils';

/**
 * Money at a glance: will the coming bills be covered, what's coming up,
 * this month's spending, what you have against your target mix, and what
 * you're saving for.
 */
export default function MoneyPage() {
  const t = useTranslations('money');
  const overview = useQuery({ queryKey: ['money', 'overview'], queryFn: () => api.get<MoneyOverview>('/api/money') });
  const [adding, setAdding] = useState(false);
  // undefined: closed; null: a new goal.
  const [goal, setGoal] = useState<MoneyGoal | null | undefined>(undefined);

  const header = (
    <>
      <PageHeader
        title={t('title')}
        action={
          <Button onClick={() => setAdding(true)} disabled={!overview.data}>
            <Plus aria-hidden />
            {t('spending.add')}
          </Button>
        }
      />
      <MoneyTabs />
    </>
  );
  if (overview.isPending) return (<>{header}<Loading /></>);
  if (overview.isError) return (<>{header}<ErrorNote message={errorMessage(overview.error)} onRetry={() => overview.refetch()} /></>);
  const data = overview.data;

  return (
    <>
      {header}
      {data.setup.accounts === 0 ? <SetUp /> : null}
      {data.setup.staleDays !== null && data.setup.staleDays > 31 ? (
        <p className="mb-6 rounded-2xl bg-late-soft px-4 py-3 text-late-ink">
          {t('setup.stale', { days: data.setup.staleDays })}{' '}
          <Link href="/money/accounts" className="font-semibold underline">
            {t('setup.updateNow')}
          </Link>
        </p>
      ) : null}
      {data.setup.spendable > 0 ? <Forecast data={data} /> : null}
      <Upcoming data={data} />
      <ThisMonth data={data} />
      {data.setup.accounts > 0 ? <Portfolio data={data} /> : null}
      <Goals data={data} onOpen={setGoal} />

      <EntrySheet open={adding} onOpenChange={setAdding} entry={null} accounts={data.accounts} mainAccountId={data.mainAccountId} currency={data.currency} today={data.today} />
      <GoalSheet open={goal !== undefined} onOpenChange={(o) => !o && setGoal(undefined)} goal={goal ?? null} accounts={data.accounts} currency={data.currency} today={data.today} />
    </>
  );
}

function SetUp() {
  const t = useTranslations('money.setup');
  return (
    <section aria-labelledby="set-up" className="mb-8 rounded-3xl bg-muted p-5">
      <h2 id="set-up" className="text-lg font-bold">
        {t('title')}
      </h2>
      <p className="mt-1 text-muted-foreground">{t('intro')}</p>
      <ol className="mt-4 flex list-decimal flex-col gap-2 pl-5">
        <li>
          <Link href="/money/accounts" className="font-semibold underline">
            {t('accounts')}
          </Link>
        </li>
        <li>
          <Link href="/money/bills" className="font-semibold underline">
            {t('income')}
          </Link>
        </li>
        <li>
          <Link href="/money/bills" className="font-semibold underline">
            {t('bills')}
          </Link>
        </li>
      </ol>
    </section>
  );
}

function Forecast({ data }: { data: MoneyOverview }) {
  const t = useTranslations('money');
  const locale = useLocale();
  const { money, whole } = useMoneyFormat(data.currency);
  const { shortfall, lowest, cushion, everydayPerDay } = data.forecast;
  const list = new Intl.ListFormat(locale, { type: 'conjunction' }).format(data.available.accounts.map((a) => `${a.name} ${money(a.value)}`));

  return (
    <section aria-labelledby="available" className="rounded-3xl border p-5">
      <h2 id="available" className="font-semibold text-muted-foreground">
        {t('available')}
      </h2>
      <p className="mt-1 text-4xl font-bold tabular-nums">{money(data.available.total)}</p>
      <p className="mt-1 text-sm text-muted-foreground">{list}</p>

      {shortfall ? (
        <div role="status" className="mt-5 rounded-2xl bg-late-soft p-4 text-late-ink">
          <p className="text-lg font-bold">{t('forecast.shortTitle', { amount: money(shortfall.amount), date: formatDay(shortfall.date, locale, 'short') })}</p>
          <p className="mt-1">
            {shortfall.bill ? t('forecast.shortBill', { bill: shortfall.bill.title, amount: money(shortfall.bill.amount) }) : t('forecast.shortEveryday')}
            {cushion > 0 ? ` ${t('forecast.shortCushion', { cushion: money(cushion) })}` : ''}
          </p>
          <p className="mt-1">{t('forecast.shortWhat')}</p>
        </div>
      ) : (
        <div role="status" className="mt-5">
          <p className="text-lg font-bold text-done">{t('forecast.okTitle', { days: data.horizonDays })}</p>
          <p className="text-muted-foreground">{t('forecast.okLowest', { amount: money(lowest.balance), date: formatDayMonth(lowest.date, locale) })}</p>
        </div>
      )}

      <ForecastChart data={data} />
      <p className="mt-3 text-sm text-muted-foreground">{t('forecast.everyday', { amount: whole(everydayPerDay) })}</p>
    </section>
  );
}

/** The bills and income in the forecast, with a Paid button on bills. */
function Upcoming({ data }: { data: MoneyOverview }) {
  const t = useTranslations('money.upcoming');
  const locale = useLocale();
  const { money } = useMoneyFormat(data.currency);
  const queryClient = useQueryClient();
  const pay = useMutation({
    mutationFn: (e: { taskId: string; dueDate: string }) => api.post(`/api/tasks/${e.taskId}/complete`, { date: e.dueDate }),
    onSuccess: () => {
      toast.success(t('paidToast'));
      queryClient.invalidateQueries({ queryKey: ['money'] });
      queryClient.invalidateQueries({ queryKey: ['today'] });
      queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const events = data.forecast.events;

  return (
    <section aria-labelledby="upcoming" className="mt-10">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="upcoming" className="text-lg font-bold">
          {t('title')}
        </h2>
        <Link href="/money/bills" className="text-sm font-semibold underline">
          {t('allBills')}
        </Link>
      </div>
      {events.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('empty', { days: data.horizonDays })}</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted-foreground">{t('total', { amount: money(data.forecast.billsTotal), days: data.horizonDays })}</p>
          <ul className="mt-2 divide-y">
            {events.map((e) => {
              const overdue = e.kind === 'bill' && e.dueDate < data.today;
              return (
                <li key={`${e.kind}-${e.taskId ?? e.title}-${e.dueDate}`} className="flex min-h-14 items-center gap-3 py-2">
                  <span className={cn('w-16 shrink-0 text-sm font-semibold tabular-nums', overdue ? 'text-late-ink' : 'text-muted-foreground')}>
                    {formatDayMonth(e.dueDate, locale)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">
                      {e.emoji ? <span aria-hidden>{e.emoji} </span> : null}
                      {e.title}
                    </span>
                    {overdue ? <span className="block text-sm text-late-ink">{t('overdue')}</span> : null}
                    {e.kind === 'income' ? <span className="block text-sm text-muted-foreground">{t('income')}</span> : null}
                  </span>
                  <span className={cn('shrink-0 font-bold tabular-nums', e.kind === 'income' && 'text-done')}>
                    {e.kind === 'income' ? '+' : ''}
                    {money(e.amount)}
                  </span>
                  {e.kind === 'bill' && e.taskId ? (
                    <BusyButton
                      variant="outline"
                      size="sm"
                      busy={pay.isPending && pay.variables?.taskId === e.taskId && pay.variables.dueDate === e.dueDate}
                      onClick={() => pay.mutate({ taskId: e.taskId!, dueDate: e.dueDate })}
                      aria-label={t('payLabel', { title: e.title, amount: money(e.amount) })}
                    >
                      {t('pay')}
                    </BusyButton>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function ThisMonth({ data }: { data: MoneyOverview }) {
  const t = useTranslations('money.month');
  const tc = useTranslations('money.categories');
  const locale = useLocale();
  const { money } = useMoneyFormat(data.currency);
  const m = data.month;
  return (
    <section aria-labelledby="this-month" className="mt-10">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="this-month" className="text-lg font-bold">
          {formatMonth(`${m.month}-01`, locale, 'long', false)}
        </h2>
        <Link href="/money/spending" className="text-sm font-semibold underline">
          {t('seeAll')}
        </Link>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2">
        {(
          [
            ['spent', m.spent],
            ['saved', m.saved],
            ['received', m.received],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="rounded-2xl bg-muted px-3 py-2">
            <dt className="text-sm text-muted-foreground">{t(key)}</dt>
            <dd className="text-lg font-bold tabular-nums">{money(value)}</dd>
          </div>
        ))}
      </dl>
      {m.categories.length === 0 ? (
        <p className="mt-3 text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {m.categories.slice(0, 6).map((c) => {
            const over = c.budget !== null && c.spent > c.budget;
            return (
              <li key={c.category}>
                <div className="mb-1 flex items-baseline justify-between gap-3">
                  <span className="truncate font-semibold">
                    <span aria-hidden>{CATEGORY_EMOJI[c.category]} </span>
                    {tc(c.category)}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">
                    {c.budget !== null ? t('ofBudget', { spent: money(c.spent), budget: money(c.budget) }) : money(c.spent)}
                  </span>
                </div>
                {c.budget !== null ? (
                  <>
                    <Meter value={c.spent} goal={c.budget} color={over ? 'var(--late)' : 'var(--done)'} label={t('ofBudget', { spent: money(c.spent), budget: money(c.budget) })} />
                    {over ? <p className="mt-1 text-sm font-semibold text-late-ink">{t('over', { amount: money(c.spent - c.budget) })}</p> : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Portfolio({ data }: { data: MoneyOverview }) {
  const t = useTranslations('money.portfolio');
  const tcl = useTranslations('money.classes');
  const locale = useLocale();
  const { money, whole, short } = useMoneyFormat(data.currency);
  const { netWorth, allocation, emergency } = data.portfolio;
  const classes = allocation.classes.filter((c) => c.value > 0 || (c.target ?? 0) > 0);

  return (
    <section aria-labelledby="portfolio" className="mt-10">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="portfolio" className="text-lg font-bold">
          {t('title')}
        </h2>
        <Link href="/money/accounts" className="text-sm font-semibold underline">
          {t('manage')}
        </Link>
      </div>
      <p className="mt-2 text-3xl font-bold tabular-nums">{money(netWorth)}</p>
      <p className="text-sm text-muted-foreground">{t('netWorth')}</p>
      {data.trend.filter((p) => p.value !== 0).length >= 2 ? (
        <div className="mt-4">
          <TrendLine
            points={data.trend.filter((p) => p.value !== 0).map((p) => ({ at: `${p.month}-15T00:00:00Z`, value: p.value }))}
            unit=""
            label={t('trendLabel', { from: short(data.trend[0]!.value), to: short(netWorth) })}
            formatValue={short}
            formatAt={(iso) => formatMonth(iso.slice(0, 10), locale, 'short', true)}
          />
        </div>
      ) : null}

      <h3 className="mt-8 font-bold">{t('mix')}</h3>
      {!allocation.hasTarget ? <p className="mt-1 text-sm text-muted-foreground">{t('noTarget')}</p> : null}
      <ul className="mt-3 flex flex-col gap-4">
        {classes.map((c) => {
          const off = c.drift !== null && Math.abs(c.drift) >= 5;
          return (
            <li key={c.assetClass}>
              <div className="mb-1 flex items-baseline justify-between gap-3">
                <span className="font-semibold">{tcl(c.assetClass)}</span>
                <span className="text-sm tabular-nums">
                  <span className="font-bold">{t('share', { value: Math.round(c.share) })}</span>
                  {c.target !== null ? <span className="text-muted-foreground"> {t('target', { value: c.target })}</span> : null}
                  <span className="text-muted-foreground"> {money(c.value)}</span>
                </span>
              </div>
              {/* The bar is the share now; the tick is your target. */}
              <div className="relative h-2.5 rounded-full bg-muted" role="img" aria-label={t('mixBar', { name: tcl(c.assetClass), share: Math.round(c.share), target: c.target ?? 0 })}>
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, c.share)}%` }} />
                {c.target !== null ? <div className="absolute -top-1 h-[18px] w-0.5 rounded bg-foreground" style={{ left: `calc(${c.target}% - 1px)` }} /> : null}
              </div>
              {off ? (
                <p className="mt-1 text-sm font-semibold text-late-ink">
                  {c.drift! > 0 ? t('over', { points: Math.round(c.drift!) }) : t('under', { points: Math.round(-c.drift!) })}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="mt-8 rounded-2xl bg-muted p-4">
        <h3 className="font-bold">{t('emergency')}</h3>
        {emergency.months === null ? (
          <p className="mt-1 text-muted-foreground">{t('emergencyUnknown')}</p>
        ) : (
          <>
            <p className="mt-1 text-2xl font-bold">{t('emergencyMonths', { months: emergency.months })}</p>
            <div className="mt-2">
              <Meter
                value={emergency.months}
                goal={emergency.target || null}
                color={emergency.months >= emergency.target ? 'var(--done)' : 'var(--late)'}
                label={t('emergencyMeter', { months: emergency.months, target: emergency.target })}
              />
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {t('emergencyHint', { reachable: money(emergency.reachable), spend: whole(emergency.monthlySpend), target: emergency.target })}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function Goals({ data, onOpen }: { data: MoneyOverview; onOpen: (goal: MoneyGoal | null) => void }) {
  const t = useTranslations('money.goals');
  const locale = useLocale();
  const { money } = useMoneyFormat(data.currency);
  return (
    <section aria-labelledby="goals" className="mt-10 mb-6">
      <div className="flex items-center justify-between gap-3">
        <h2 id="goals" className="text-lg font-bold">
          {t('title')}
        </h2>
        <Button variant="outline" size="sm" onClick={() => onOpen(null)}>
          <Plus aria-hidden />
          {t('add')}
        </Button>
      </div>
      {data.goals.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="mt-3 grid gap-3 sm:grid-cols-2">
          {data.goals.map((g) => (
            <li key={g.id}>
              <button type="button" onClick={() => onOpen(g)} className="flex w-full flex-col gap-2 rounded-2xl border p-4 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate font-bold">
                    {g.emoji ? <span aria-hidden>{g.emoji} </span> : null}
                    {g.name}
                  </span>
                  <span className="shrink-0 font-bold tabular-nums">{t('percent', { value: g.percent })}</span>
                </span>
                <Meter value={g.saved} goal={g.targetAmount} color="var(--done)" label={t('progress', { saved: money(g.saved), target: money(g.targetAmount) })} />
                <span className="text-sm tabular-nums">{t('progress', { saved: money(g.saved), target: money(g.targetAmount) })}</span>
                <span className="text-sm text-muted-foreground">
                  {g.percent >= 100
                    ? t('reached')
                    : g.perMonth !== null && g.targetDate
                      ? t('perMonth', { amount: money(Math.ceil(g.perMonth)), date: formatMonth(g.targetDate, locale, 'short', true) })
                      : t('noDate')}
                  {g.accountName ? ` ${t('keptIn', { account: g.accountName })}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
