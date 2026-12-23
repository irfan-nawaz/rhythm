'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowRight, ArrowUp, Bell, ChevronLeft, ChevronRight, Info, Plus, Target } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { WeightTrend } from '@/components/charts';
import { BusyButton, EmptyState, ErrorNote, Loading, Meter, Segmented } from '@/components/kit';
import { useScheduleText } from '@/components/schedule-text';
import { LogWeightSheet, usePaceText, WeightGoalSheet } from '@/components/weight-kit';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type Group, type WeightOverview, type WeightPoint } from '@/lib/api';
import { addDays, formatDay, formatDayMonth, relativeDay } from '@/lib/time';

const RANGES = { month: 30, quarter: 91, year: 365, all: Infinity } as const;
type Range = keyof typeof RANGES;
/** Enough of the history to see a week or two; the rest is a tap away. */
const FIRST_ROWS = 10;

/** `log`: a day to open the form for straight away. */
export function WeightView({ log }: { log: string | null }) {
  const t = useTranslations('weight');
  const tNav = useTranslations('nav');
  const weight = useQuery({ queryKey: ['weight'], queryFn: () => api.get<WeightOverview>('/api/weight') });
  const [logging, setLogging] = useState(log !== null);
  const [editing, setEditing] = useState<WeightPoint | null>(null);
  const [settingGoal, setSettingGoal] = useState(false);

  // Opened once; take it out of the address so a reload doesn't open it again.
  useEffect(() => {
    if (log) window.history.replaceState(null, '', '/fitness/weight');
  }, [log]);

  const data = weight.data;
  return (
    <>
      <Link href="/fitness" className="mt-6 inline-flex items-center gap-1 font-semibold text-muted-foreground">
        <ChevronLeft size={18} aria-hidden /> {tNav('fitness')}
      </Link>
      <header className="mt-3 mb-6 flex items-center justify-between gap-4">
        <h1 className="text-[1.75rem] leading-tight font-bold">{t('title')}</h1>
        {data?.latest ? (
          <Button onClick={() => setLogging(true)}>
            <Plus aria-hidden />
            {t('logButton')}
          </Button>
        ) : null}
      </header>

      {weight.isPending ? (
        <Loading />
      ) : weight.isError ? (
        <ErrorNote message={errorMessage(weight.error)} onRetry={() => weight.refetch()} />
      ) : !data?.latest ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyBody')}>
          <Button onClick={() => setLogging(true)}>
            <Plus aria-hidden />
            {t('logButton')}
          </Button>
        </EmptyState>
      ) : (
        <>
          <Now weight={data} />
          <Trend weight={data} />
          <Goal weight={data} onEdit={() => setSettingGoal(true)} />
          <WeighIn weight={data} />
          <History weight={data} onEdit={setEditing} />
          <WeightGoalSheet open={settingGoal} onOpenChange={setSettingGoal} weight={data} />
        </>
      )}

      {data ? (
        <LogWeightSheet
          open={logging || editing !== null}
          onOpenChange={(open) => {
            if (open) return;
            setLogging(false);
            setEditing(null);
          }}
          today={data.today}
          initialDay={log}
          entries={data.entries}
          editing={editing}
        />
      ) : null}
    </>
  );
}

/** The number to go by: the trend, not this morning's scale. */
function Now({ weight }: { weight: WeightOverview }) {
  const t = useTranslations('weight');
  const locale = useLocale();
  const one = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pace = usePaceText()(weight.perWeek);
  const latest = weight.latest!;
  const Arrow = weight.perWeek === null || Math.abs(weight.perWeek) < 0.1 ? ArrowRight : weight.perWeek < 0 ? ArrowDown : ArrowUp;
  return (
    <section aria-label={t('now')} className="mb-6">
      <p className="text-6xl leading-none font-bold tracking-tight tabular-nums">
        {one.format(weight.trendKg!)}
        <span className="ml-1.5 text-2xl font-semibold tracking-normal text-muted-foreground">kg</span>
      </p>
      <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        {pace ? (
          <span className="flex items-center gap-1 font-semibold">
            <Arrow aria-hidden className="size-4" />
            {pace}
          </span>
        ) : null}
        <span className="text-muted-foreground">
          {t('latest', { kg: one.format(latest.kg), day: relativeDay(latest.day, weight.today, locale).toLocaleLowerCase(locale) })}
        </span>
      </p>
      {weight.entries.length > 1 ? <p className="mt-1 text-sm text-muted-foreground">{t('trendHint')}</p> : null}
      {weight.losingTooFast ? (
        <p role="note" className="mt-4 flex gap-2 rounded-2xl bg-late-soft px-4 py-3 text-late-ink">
          <Info aria-hidden className="mt-0.5 size-5 shrink-0" />
          {t('tooFast', { kg: one.format(-weight.perWeek!) })}
        </p>
      ) : null}
    </section>
  );
}

function Trend({ weight }: { weight: WeightOverview }) {
  const t = useTranslations('weight');
  const locale = useLocale();
  const [range, setRange] = useState<Range>('quarter');
  const one = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const tick = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const from = RANGES[range] === Infinity ? '' : addDays(weight.today, -RANGES[range]);
  const days = weight.entries.map((e, i) => ({ day: e.day, value: e.kg, trend: weight.trend[i]!.kg })).filter((d) => d.day >= from);
  if (weight.entries.length < 2) return null;
  return (
    <section aria-label={t('trendTitle')} className="mb-8">
      <Segmented value={range} onChange={setRange} label={t('range')} options={(Object.keys(RANGES) as Range[]).map((r) => ({ value: r, label: t(`ranges.${r}`) }))} />
      {days.length >= 2 ? (
        <>
          <p aria-hidden className="mt-4 mb-2 flex gap-4 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded bg-primary" />
              {t('legendTrend')}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-muted-foreground/60" />
              {t('legendScale')}
            </span>
          </p>
          <WeightTrend
            days={days}
            goal={weight.goal?.targetKg ?? null}
            label={t('chartLabel', { from: one.format(days[0]!.trend), to: one.format(days.at(-1)!.trend) })}
            goalLabel={t('goalShort')}
            formatValue={(n) => one.format(n)}
            formatTick={(n) => tick.format(n)}
            formatDay={(d) => formatDayMonth(d, locale)}
            names={{ trend: t('legendTrend'), value: t('legendScale') }}
          />
        </>
      ) : (
        <p className="mt-4 rounded-2xl bg-muted px-4 py-6 text-center text-muted-foreground">{t('nothingInRange')}</p>
      )}
    </section>
  );
}

function Goal({ weight, onEdit }: { weight: WeightOverview; onEdit: () => void }) {
  const t = useTranslations('weight.goal');
  const locale = useLocale();
  const one = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const day = (d: string) => formatDay(d, locale, 'short');
  const goal = weight.goal;
  if (!goal) {
    return (
      <section aria-labelledby="goal" className="mb-3 flex items-center gap-4 rounded-3xl bg-muted p-4">
        <Target aria-hidden className="size-6 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 id="goal" className="font-bold">
            {t('none')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('noneBody')}</p>
        </div>
        <Button variant="outline" onClick={onEdit}>
          {t('set')}
        </Button>
      </section>
    );
  }
  const status = goal.reached
    ? t('reached')
    : goal.schedule === 'late'
      ? goal.laterDay
        ? t('late', { date: day(goal.targetDay!), later: day(goal.laterDay) })
        : t('lateTighten', { date: day(goal.targetDay!) })
      : goal.schedule === 'on_time'
        ? t('onTime', { date: day(goal.targetDay!) })
        : goal.expectedDay
          ? t('expected', { date: day(goal.expectedDay) })
          : goal.targetDay
            ? t('by', { date: day(goal.targetDay) })
            : null;
  return (
    <section aria-labelledby="goal" className="mb-3 rounded-3xl bg-muted p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="goal" className="text-sm font-semibold text-muted-foreground">
            {t('title')}
          </h2>
          <p className="text-2xl font-bold">{one.format(goal.targetKg)} kg</p>
        </div>
        <Button variant="outline" size="sm" onClick={onEdit}>
          {t('change')}
        </Button>
      </div>
      <div className="mt-3">
        <Meter value={goal.percent} goal={100} color="var(--done)" label={t('title')} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {goal.reached ? null : <span className="font-semibold text-foreground">{t('left', { kg: one.format(goal.leftKg) })} </span>}
        {status}
      </p>
    </section>
  );
}

/** A weekly task that ticks itself off when the weight is logged: made in one tap, changed on Tasks. */
function WeighIn({ weight }: { weight: WeightOverview }) {
  const t = useTranslations('weight.reminder');
  const queryClient = useQueryClient();
  const scheduleText = useScheduleText();
  const add = useMutation({
    mutationFn: async () => {
      const { groups } = await api.get<{ groups: Group[] }>('/api/groups');
      const personal = groups.find((g) => g.kind === 'personal') ?? groups[0]!;
      return api.post('/api/tasks', {
        groupId: personal.id,
        title: t('taskTitle'),
        emoji: '⚖️',
        scheduleType: 'weekly',
        daysOfWeek: [1],
        dueTime: '07:30',
        graceMinutes: 60,
        autoComplete: 'weight',
      });
    },
    onSuccess: () => {
      toast.success(t('added'));
      ['weight', 'tasks', 'today', 'calendar', 'dashboard'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const reminder = weight.reminder;
  return (
    <section aria-labelledby="weigh-in" className="mb-8 flex items-center gap-4 rounded-3xl bg-muted p-4">
      <Bell aria-hidden className="size-6 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <h2 id="weigh-in" className="font-bold">
          {reminder ? reminder.title : t('title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {reminder
            ? scheduleText({ ...reminder, timesPerWeek: null, startDate: null, dayOfMonth: null, monthOfYear: null, intervalDays: null })
            : t('body')}
        </p>
      </div>
      {reminder ? (
        <Button variant="outline" asChild>
          <Link href="/tasks">{t('open')}</Link>
        </Button>
      ) : (
        <BusyButton variant="outline" busy={add.isPending} onClick={() => add.mutate()}>
          {t('add')}
        </BusyButton>
      )}
    </section>
  );
}

function History({ weight, onEdit }: { weight: WeightOverview; onEdit: (entry: WeightPoint) => void }) {
  const t = useTranslations('weight');
  const locale = useLocale();
  const [all, setAll] = useState(false);
  const one = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const trend = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const rows = weight.entries.map((e, i) => ({ ...e, trend: weight.trend[i]!.kg })).reverse();
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);
  return (
    <section aria-labelledby="history">
      <h2 id="history" className="mb-1 text-lg font-bold">
        {t('history')}
      </h2>
      <ul className="divide-y">
        {shown.map((e) => (
          <li key={e.day}>
            <button
              type="button"
              onClick={() => onEdit({ day: e.day, kg: e.kg })}
              className="flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-muted"
              aria-label={t('editRow', { day: formatDay(e.day, locale), kg: one.format(e.kg) })}
            >
              <span className="min-w-0 flex-1">{relativeDay(e.day, weight.today, locale)}</span>
              <span className="text-sm text-muted-foreground">{t('trendRow', { kg: trend.format(e.trend) })}</span>
              <span className="w-20 text-right font-semibold tabular-nums">{one.format(e.kg)} kg</span>
              <ChevronRight size={18} className="shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {rows.length > FIRST_ROWS ? (
        <Button variant="ghost" size="sm" className="mt-1" onClick={() => setAll(!all)}>
          {all ? t('showFewer') : t('showAll', { count: rows.length })}
        </Button>
      ) : null}
    </section>
  );
}
