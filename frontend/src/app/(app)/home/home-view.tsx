'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  CircleAlert,
  Clock,
  ListChecks,
  MessageCircle,
  PiggyBank,
  RefreshCw,
  Settings,
  Target,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Fragment, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AskBar } from '@/components/ask-bar';
import { useStartWorkout } from '@/components/fitness-kit';
import { LogMealSheet, type LoggableMeal } from '@/components/kitchen-kit';
import { BusyButton, ErrorNote, Loading, Meter } from '@/components/kit';
import { useMe } from '@/components/me';
import { skyClass, useZonedNow } from '@/components/sky';
import { usePaceText } from '@/components/weight-kit';
import { Button } from '@/components/ui/button';
import { StarterEmpty } from '@/app/(app)/today/today-view';
import { api, errorMessage, type AttentionItem, type DashboardResponse, type MoneyCategory } from '@/lib/api';
import { storeGroup } from '@/lib/kitchen';
import { formatMoney } from '@/lib/money';
import { formatClock, formatDay, formatDuration, phaseOf, relativeDay } from '@/lib/time';
import { cn } from '@/lib/utils';

const KEY = ['dashboard'];
/** Enough to act on without scrolling past the rest of Home. */
const FIRST_ITEMS = 5;

/**
 * Home: the few things that need you now, most urgent first, each with the
 * one action it needs; then a glance at today's tasks, money, food, the
 * shopping list and workouts. Sections only appear for the parts of the app
 * someone uses.
 */
export function HomeView() {
  const t = useTranslations('home');
  const tt = useTranslations('today');
  const me = useMe();
  const locale = useLocale();
  const router = useRouter();
  const queryClient = useQueryClient();
  const now = useZonedNow(me.timezone);
  const dashboard = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<DashboardResponse>('/api/dashboard'),
    refetchInterval: 60_000, // "due" turns into "late" as the clock moves
  });
  const [logging, setLogging] = useState<LoggableMeal | null>(null);

  const refresh = () => ['dashboard', 'today', 'calendar', 'money'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
  const undo = useMutation({
    mutationFn: ({ taskId, date }: { taskId: string; date: string }) => api.del(`/api/tasks/${taskId}/complete?date=${date}`),
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: refresh,
  });
  // Ticking off from Home: the line goes at once, and comes back if the server says no.
  const tick = useMutation({
    mutationFn: ({ taskId, date }: { key: string; taskId: string; date: string; title: string }) =>
      api.post<{ expense: { id: string; amount: number } | null }>(`/api/tasks/${taskId}/complete`, { date }),
    onMutate: async ({ key }) => {
      await queryClient.cancelQueries({ queryKey: KEY });
      const before = queryClient.getQueryData<DashboardResponse>(KEY);
      if (before) queryClient.setQueryData<DashboardResponse>(KEY, { ...before, attention: before.attention.filter((a) => a.key !== key) });
      return { before };
    },
    onSuccess: ({ expense }, { taskId, date, title }) => {
      if (expense) {
        toast.success(tt('billPaid', { amount: formatMoney(expense.amount, me.currency ?? 'INR', locale) }), {
          action: { label: tt('billChange'), onClick: () => router.push(`/money/spending?entry=${expense.id}`) },
        });
      } else {
        toast.success(t('ticked', { title }), { action: { label: t('undo'), onClick: () => undo.mutate({ taskId, date }) } });
      }
    },
    onError: (err, _vars, context) => {
      if (context?.before) queryClient.setQueryData(KEY, context.before);
      toast.error(errorMessage(err));
    },
    onSettled: refresh,
  });

  if (dashboard.isPending) return <Loading />;
  if (dashboard.isError) return <ErrorNote message={errorMessage(dashboard.error)} onRetry={() => dashboard.refetch()} />;

  const data = dashboard.data;
  const nothingYet = data.tasks?.total === 0 && data.tasks.weekly.length === 0 && !data.money && !data.food && !data.groceries && !data.fitness;
  // Counts as one of the things that need you, however many cards there are.
  const waiting = data.waitingForYou ?? 0;
  const needsYou = data.attention.length + (waiting > 0 ? 1 : 0);
  const phase = phaseOf(now.hour, now.minute);
  const next = data.tasks?.next ?? null;
  const nextText = next
    ? next.assigneeName
      ? t('nextFor', { title: next.title, name: next.assigneeName, time: formatClock(next.dueAt, me.timezone) })
      : t('next', { title: next.title, time: formatClock(next.dueAt, me.timezone) })
    : null;

  return (
    <>
      <header className={cn('sky mt-3 rounded-[2rem] px-5 pt-5 pb-6 md:mt-4', skyClass[phase])}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-semibold opacity-80">{tt(`greeting.${phase}`, { name: me.name.split(' ')[0] ?? me.name })}</p>
            <p className="mt-0.5 font-semibold">{formatDay(data.today, locale)}</p>
          </div>
          {/* Settings left the phone's bottom bar to make room for Home. */}
          <Button asChild variant="ghost" size="icon" className="-mr-2 md:hidden">
            <Link href="/settings" aria-label={t('settings')}>
              <Settings />
            </Link>
          </Button>
        </div>
        <h1 className="mt-5 text-4xl leading-tight font-bold">
          {nothingYet ? t('welcome', { name: me.name.split(' ')[0] ?? me.name }) : t('headline', { count: needsYou })}
        </h1>
        <p className="mt-1 font-semibold opacity-80">
          {data.tasks && data.tasks.total > 0 ? t('tasksDone', { done: data.tasks.done, total: data.tasks.total }) : nextText ?? t('noTasks')}
        </p>
        <AskBar about="home" className="mt-5 bg-background" />
      </header>

      {nothingYet ? (
        <StarterEmpty />
      ) : (
        <>
          {needsYou > 0 ? (
            <NeedsYou waiting={waiting} items={data.attention} today={data.today} onTick={(item, date) => tick.mutate({ key: item.key, taskId: item.taskId, date, title: item.title })} />
          ) : null}
          <Tiles data={data} timezone={me.timezone} nextText={nextText} onLog={setLogging} />
        </>
      )}

      {data.unavailable.length > 0 ? (
        <p role="status" className="mt-6 flex flex-wrap items-center gap-2 rounded-2xl bg-muted px-4 py-3 text-muted-foreground">
          {t('unavailable', { sections: data.unavailable.map((s) => t(`sections.${s}`)).join(', ') })}
          <Button variant="link" className="h-auto p-0" onClick={() => dashboard.refetch()}>
            {t('retry')}
          </Button>
        </p>
      ) : null}

      <LogMealSheet meal={logging} onOpenChange={(open) => !open && setLogging(null)} />
    </>
  );
}

// ------------------------------------------------------------------ needs you

type Tickable = Extract<AttentionItem, { taskId: string }>;

/** The header says how many; this is the list, ranked by the API. */
function NeedsYou({ waiting, items, today, onTick }: { waiting: number; items: AttentionItem[]; today: string; onTick: (item: Tickable, date: string) => void }) {
  const t = useTranslations('home');
  const tAsk = useTranslations('ask');
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST_ITEMS);
  return (
    <section aria-labelledby="needs-you" className="mt-6">
      <h2 id="needs-you" className="mb-1 text-lg font-bold">
        {t('needsYou')}
      </h2>
      <ul className="divide-y">
        {waiting > 0 ? (
          <li className="flex items-center gap-3 py-2">
            <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <MessageCircle className="size-5" />
            </span>
            <span className="min-w-0 flex-1 py-1">
              <span className="block truncate font-semibold">{tAsk('title')}</span>
              <span className="block text-sm text-muted-foreground">{tAsk('homeWaiting', { count: waiting })}</span>
            </span>
            <Button size="sm" variant="secondary" className="shrink-0" asChild>
              <Link href="/ask">{t('actions.review')}</Link>
            </Button>
          </li>
        ) : null}
        {shown.map((item) => (
          <AttentionRow key={item.key} item={item} today={today} onTick={onTick} />
        ))}
      </ul>
      {items.length > FIRST_ITEMS ? (
        <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setAll(!all)}>
          {all ? t('showFewer') : t('showMore', { count: items.length - FIRST_ITEMS })}
        </Button>
      ) : null}
    </section>
  );
}

const KIND_ICON: Record<AttentionItem['kind'], LucideIcon> = {
  task: Clock,
  bill: CalendarClock,
  bill_soon: CalendarClock,
  weekly: Target,
  catch_up: ListChecks,
  shortfall: TriangleAlert,
  budget: PiggyBank,
  stale_balances: RefreshCw,
};

/** What a line says, where tapping it goes, and the one thing to do about it. */
function useAttentionText() {
  const t = useTranslations('home');
  const tc = useTranslations('money.categories');
  const me = useMe();
  const locale = useLocale();
  const money = (n: number) => formatMoney(Math.round(n), me.currency ?? 'INR', locale);
  const late = (dueAt: string) => formatDuration(Math.max(60, Math.round((Date.now() - Date.parse(dueAt)) / 60_000) * 60));
  const day = (date: string, today: string) => relativeDay(date, today, locale).toLocaleLowerCase(locale);

  return (item: AttentionItem, today: string): { title: string; detail: string; href: string; action: { label: string; date: string } | { label: string; href: string } } => {
    switch (item.kind) {
      case 'task':
        return {
          title: item.title,
          detail:
            item.status === 'overdue'
              ? item.assigneeName
                ? t('lateFor', { name: item.assigneeName, time: late(item.dueAt) })
                : t('late', { time: late(item.dueAt) })
              : t('dueAt', { time: formatClock(item.dueAt, me.timezone) }),
          href: '/today',
          action: { label: t('actions.done'), date: item.occurrenceDate },
        };
      case 'bill':
        return {
          title: item.title,
          detail:
            item.occurrenceDate < today
              ? t('billLate', { amount: money(item.amount ?? 0), date: formatDay(item.occurrenceDate, locale, 'short') })
              : t('billDueAt', { amount: money(item.amount ?? 0), time: formatClock(item.dueAt, me.timezone) }),
          href: '/money/bills',
          action: { label: t('actions.paid'), date: item.occurrenceDate },
        };
      case 'bill_soon':
        return {
          title: item.title,
          detail: t('billSoon', { amount: money(item.amount), day: day(item.date, today) }),
          href: '/money/bills',
          action: { label: t('actions.paid'), date: item.date },
        };
      case 'weekly':
        return {
          title: item.title,
          detail: t('weekly', { count: item.count, target: item.target, days: item.daysLeft }),
          href: '/today',
          action: { label: t('actions.doneToday'), date: today },
        };
      case 'catch_up':
        return {
          title: t('catchUpTitle', { count: item.count }),
          detail: item.tasks.map((x) => (x.assigneeName ? `${x.title} (${x.assigneeName})` : x.title)).join(', '),
          href: '/today',
          action: { label: t('actions.review'), href: '/today' },
        };
      case 'shortfall':
        return {
          title: t('shortfallTitle'),
          detail: item.bill
            ? t('shortfallBill', { amount: money(item.amount), date: formatDay(item.date, locale, 'short'), bill: item.bill })
            : t('shortfall', { amount: money(item.amount), date: formatDay(item.date, locale, 'short') }),
          href: '/money',
          action: { label: t('actions.open'), href: '/money' },
        };
      case 'budget':
        return {
          title: t('budgetTitle', { category: tc(item.category as MoneyCategory) }),
          detail: t('budget', { spent: money(item.spent), budget: money(item.budget) }),
          href: '/money/spending',
          action: { label: t('actions.open'), href: '/money/spending' },
        };
      case 'stale_balances':
        return {
          title: t('staleTitle'),
          detail: t('stale', { days: item.days }),
          href: '/money/accounts',
          action: { label: t('actions.update'), href: '/money/accounts' },
        };
    }
  };
}

function AttentionRow({ item, today, onTick }: { item: AttentionItem; today: string; onTick: (item: Tickable, date: string) => void }) {
  const text = useAttentionText();
  const { title, detail, href, action } = text(item, today);
  const urgent = item.severity === 'critical';
  const Icon = urgent && (item.kind === 'task' || item.kind === 'bill') ? CircleAlert : KIND_ICON[item.kind];
  const emoji = 'emoji' in item ? item.emoji : null;
  return (
    <li className="flex items-center gap-3 py-2">
      <span
        aria-hidden
        className={cn('flex size-10 shrink-0 items-center justify-center rounded-full text-lg', urgent ? 'bg-late-soft text-late-ink' : 'bg-muted text-muted-foreground')}
      >
        {emoji ?? <Icon className="size-5" />}
      </span>
      <Link href={href} className="min-w-0 flex-1 rounded-lg py-1 outline-none focus-visible:ring-3 focus-visible:ring-ring">
        <span className="block truncate font-semibold">{title}</span>
        <span className={cn('flex items-start gap-1 text-sm', urgent ? 'font-semibold text-late-ink' : 'text-muted-foreground')}>
          {urgent && emoji ? <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : null}
          <span className="line-clamp-2">{detail}</span>
        </span>
      </Link>
      {'date' in action && 'taskId' in item ? (
        <Button size="sm" variant={urgent ? 'default' : 'secondary'} className="shrink-0" onClick={() => onTick(item, action.date)}>
          {action.label}
        </Button>
      ) : 'href' in action ? (
        <Button size="sm" variant="secondary" className="shrink-0" asChild>
          <Link href={action.href}>{action.label}</Link>
        </Button>
      ) : null}
    </li>
  );
}

// ------------------------------------------------------------------ tiles

/**
 * A card that opens its page when tapped anywhere: the label is the link and
 * covers the card, and any button inside sits above it.
 */
function Tile({ href, label, wide, onOpen, children }: { href: string; label: string; wide?: boolean; onOpen?: () => void; children: ReactNode }) {
  return (
    <section className={cn('relative flex min-h-32 flex-col rounded-3xl bg-muted p-4', wide && 'col-span-2')}>
      <h2 className="text-sm font-semibold text-muted-foreground">
        <Link href={href} onClick={onOpen} className="outline-none after:absolute after:inset-0 after:rounded-3xl focus-visible:after:ring-3 focus-visible:after:ring-ring">
          {label}
        </Link>
      </h2>
      {children}
    </section>
  );
}

const Value = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cn('mt-1 text-2xl leading-tight font-semibold', className)}>{children}</p>;
const Detail = ({ children }: { children: ReactNode }) => <p className="mt-auto pt-2 text-sm text-muted-foreground">{children}</p>;

/**
 * The glance: two to a row. A card with an action in it (log a planned meal)
 * takes a whole row, and so does the last card if it would be on its own.
 */
function Tiles({ data, timezone, nextText, onLog }: { data: DashboardResponse; timezone: string; nextText: string | null; onLog: (meal: LoggableMeal) => void }) {
  const t = useTranslations('home');
  const foodWide = !!data.food?.planned.some((p) => p.kcal != null);
  const tiles: { key: string; wide: boolean; render: (wide: boolean) => ReactNode }[] = [];
  if (data.tasks && data.tasks.total > 0) tiles.push({ key: 'today', wide: false, render: (wide) => <TodayTile tasks={data.tasks!} nextText={nextText} wide={wide} /> });
  if (data.money) tiles.push({ key: 'money', wide: false, render: (wide) => <MoneyTile money={data.money!} today={data.today} wide={wide} /> });
  if (data.food) tiles.push({ key: 'food', wide: foodWide, render: (wide) => <FoodTile food={data.food!} onLog={onLog} wide={wide} /> });
  if (data.groceries) tiles.push({ key: 'groceries', wide: false, render: (wide) => <GroceriesTile groceries={data.groceries!} wide={wide} /> });
  if (data.tasks && data.tasks.weekly.length > 0) tiles.push({ key: 'week', wide: false, render: (wide) => <WeekTile weekly={data.tasks!.weekly} wide={wide} /> });
  if (data.fitness?.weight) tiles.push({ key: 'weight', wide: false, render: (wide) => <WeightTile weight={data.fitness!.weight!} today={data.today} wide={wide} /> });
  // Someone who only logs their weight has no workouts to show.
  if (data.fitness && (data.fitness.last || data.fitness.inProgress || data.fitness.upNext || !data.fitness.weight)) {
    const action = !!(data.fitness.inProgress ?? data.fitness.upNext);
    tiles.push({ key: 'fitness', wide: action, render: (wide) => <FitnessTile fitness={data.fitness!} today={data.today} timezone={timezone} wide={wide} /> });
  }
  const halves = tiles.filter((x) => !x.wide);
  if (halves.length % 2 === 1) halves.at(-1)!.wide = true;
  if (tiles.length === 0) return null;
  return (
    <section aria-label={t('glance')} className="mt-8 grid grid-cols-2 gap-3">
      {tiles.map((x) => (
        <Fragment key={x.key}>{x.render(x.wide)}</Fragment>
      ))}
    </section>
  );
}

function TodayTile({ tasks, nextText, wide }: { tasks: NonNullable<DashboardResponse['tasks']>; nextText: string | null; wide: boolean }) {
  const t = useTranslations('home.tiles');
  return (
    <Tile href="/today" label={t('today')} wide={wide}>
      <Value>{t('todayValue', { done: tasks.done, total: tasks.total })}</Value>
      <div className="mt-2">
        <Meter value={tasks.done} goal={Math.max(tasks.total, 1)} color="var(--done)" label={t('today')} />
      </div>
      <Detail>{tasks.done === tasks.total ? t('todayAllDone') : (nextText ?? t('todayNoneLeft'))}</Detail>
    </Tile>
  );
}

function MoneyTile({ money, today, wide }: { money: NonNullable<DashboardResponse['money']>; today: string; wide: boolean }) {
  const t = useTranslations('home.tiles');
  const locale = useLocale();
  const fmt = (n: number) => formatMoney(Math.round(n), money.currency, locale);
  const bill = money.nextBill;
  return (
    <Tile href="/money" label={money.short ? t('money') : t('safeToSpend')} wide={wide}>
      {money.short ? (
        <>
          <Value className="flex items-center gap-1.5 text-late-ink">
            <TriangleAlert aria-hidden className="size-5 shrink-0" />
            {t('shortBy', { amount: fmt(money.short.amount) })}
          </Value>
          <p className="text-sm text-muted-foreground">{t('shortOn', { date: formatDay(money.short.date, locale, 'short') })}</p>
        </>
      ) : (
        <>
          <Value>{fmt(money.safeToSpend)}</Value>
          <p className="text-sm text-muted-foreground">{t('lowestOn', { date: formatDay(money.lowest.date, locale, 'short') })}</p>
        </>
      )}
      {/* When money is short, the date it runs out is what matters; the bill behind it is on the list above. */}
      {bill && !money.short ? <Detail>{t('nextBill', { title: bill.title, amount: fmt(bill.amount), day: relativeDay(bill.date, today, locale) })}</Detail> : null}
    </Tile>
  );
}

function FoodTile({ food, onLog, wide }: { food: NonNullable<DashboardResponse['food']>; onLog: (meal: LoggableMeal) => void; wide: boolean }) {
  const t = useTranslations('home.tiles');
  const tk = useTranslations('kitchen.mealNames');
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale);
  const next = food.planned.find((p) => p.kcal != null);
  return (
    <Tile href="/food" label={t('food')} wide={wide}>
      <Value>
        {t('kcal', { value: number.format(food.kcal.value) })}
        {food.kcal.goal ? <span className="text-base font-normal text-muted-foreground"> {t('of', { goal: number.format(food.kcal.goal) })}</span> : null}
      </Value>
      {food.kcal.goal ? (
        <div className="mt-2">
          <Meter value={food.kcal.value} goal={food.kcal.goal} color="var(--foreground)" label="kcal" />
        </div>
      ) : null}
      <Detail>
        {food.proteinG.goal ? t('protein', { value: food.proteinG.value, goal: food.proteinG.goal }) : t('proteinNoGoal', { value: food.proteinG.value })}
      </Detail>
      {next ? (
        <div className="relative z-10 mt-3 flex items-center gap-3 rounded-2xl bg-background px-3 py-2">
          <span aria-hidden className="text-xl">
            {next.emoji ?? '🍽️'}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{next.title}</span>
            <span className="block truncate text-sm text-muted-foreground">{t('onThePlan', { meal: tk(next.meal) })}</span>
          </span>
          <Button size="sm" variant="secondary" onClick={() => onLog({ id: next.id, title: next.title, emoji: next.emoji, kcal: next.kcal! })}>
            {t('log')}
          </Button>
        </div>
      ) : null}
    </Tile>
  );
}

function GroceriesTile({ groceries, wide }: { groceries: NonNullable<DashboardResponse['groceries']>; wide: boolean }) {
  const t = useTranslations('home.tiles');
  return (
    <Tile href={`/food/groceries?week=${groceries.week}`} label={t('groceries')} onOpen={() => storeGroup(groceries.groupId)} wide={wide}>
      <Value>{groceries.toBuy > 0 ? t('toBuy', { count: groceries.toBuy }) : t('allBought')}</Value>
      <div className="mt-2">
        <Meter value={groceries.done} goal={Math.max(groceries.total, 1)} color="var(--done)" label={t('groceries')} />
      </div>
      <Detail>{t('inBasket', { done: groceries.done, total: groceries.total })}</Detail>
    </Tile>
  );
}

function WeekTile({ weekly, wide }: { weekly: NonNullable<DashboardResponse['tasks']>['weekly']; wide: boolean }) {
  const t = useTranslations('home.tiles');
  return (
    <Tile href="/today" label={t('week')} wide={wide}>
      <ul className="mt-2 flex flex-col gap-2">
        {weekly.slice(0, 3).map((w) => (
          <li key={w.id}>
            <p className="flex items-baseline justify-between gap-2 text-sm">
              <span className="truncate font-semibold">{w.title}</span>
              <span className="shrink-0 text-muted-foreground">{t('weekRow', { count: w.count, target: w.target })}</span>
            </p>
            <Meter value={w.count} goal={w.target} color="var(--done)" label={w.title} />
          </li>
        ))}
      </ul>
    </Tile>
  );
}

function WeightTile({ weight, today, wide }: { weight: NonNullable<NonNullable<DashboardResponse['fitness']>['weight']>; today: string; wide: boolean }) {
  const t = useTranslations('home.tiles');
  const locale = useLocale();
  const one = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const left = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const pace = usePaceText()(weight.perWeek);
  return (
    <Tile href="/fitness/weight" label={t('weight')} wide={wide}>
      <Value>{t('weightValue', { kg: one.format(weight.kg) })}</Value>
      {pace ? <p className="text-sm text-muted-foreground">{pace}</p> : null}
      <Detail>
        {weight.leftKg !== null ? t('weightToGo', { kg: left.format(weight.leftKg) }) : t('weightLogged', { day: relativeDay(weight.day, today, locale).toLocaleLowerCase(locale) })}
      </Detail>
    </Tile>
  );
}

function FitnessTile({ fitness, today, timezone, wide }: { fitness: NonNullable<DashboardResponse['fitness']>; today: string; timezone: string; wide: boolean }) {
  const t = useTranslations('home.tiles');
  const locale = useLocale();
  const { start, busy } = useStartWorkout();
  const last = fitness.last;
  const lastDay = last ? new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(last.startedAt)) : null;
  return (
    <Tile href="/fitness" label={t('fitness')} wide={wide}>
      <Value>{t('workouts', { count: fitness.thisWeek })}</Value>
      {last && lastDay ? <Detail>{t('lastWorkout', { title: last.title, day: relativeDay(lastDay, today, locale) })}</Detail> : null}
      {fitness.inProgress ? (
        <div className="relative z-10 mt-3 flex items-center gap-3 rounded-2xl bg-background px-3 py-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{fitness.inProgress.title}</span>
            <span className="block text-sm text-muted-foreground">{t('inProgress')}</span>
          </span>
          <Button size="sm" variant="secondary" asChild>
            <Link href={`/fitness/workouts/${fitness.inProgress.id}`}>{t('resume')}</Link>
          </Button>
        </div>
      ) : fitness.upNext ? (
        <div className="relative z-10 mt-3 flex items-center gap-3 rounded-2xl bg-background px-3 py-2">
          <span aria-hidden className="text-xl">
            {fitness.upNext.emoji ?? '🏋️'}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{fitness.upNext.name}</span>
            <span className="block text-sm text-muted-foreground">{t('upNext')}</span>
          </span>
          <BusyButton size="sm" variant="secondary" busy={busy} onClick={() => start({ routineId: fitness.upNext!.id })}>
            {t('startWorkout')}
          </BusyButton>
        </div>
      ) : null}
    </Tile>
  );
}
