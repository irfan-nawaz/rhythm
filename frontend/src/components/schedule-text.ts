'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { ScheduleType } from '@/lib/api';
import { formatDay, formatDayMonth, weekdayNames } from '@/lib/time';

export interface ScheduleLike {
  scheduleType: ScheduleType;
  daysOfWeek: number[] | null;
  timesPerWeek?: number | null;
  startDate: string | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  intervalDays: number | null;
  dueTime: string;
}

/** "Every month on the 1st by 10:00": how a task or bill repeats, in words. */
export function useScheduleText(): (s: ScheduleLike) => string {
  const t = useTranslations('tasks');
  const locale = useLocale();
  const days = weekdayNames(locale);
  return (task) => {
    if (task.scheduleType === 'daily') return t('everyDay', { time: task.dueTime });
    if (task.scheduleType === 'weekly') {
      const list = task.daysOfWeek ?? [];
      const label = list.join() === '1,2,3,4,5' ? t('weekdays') : list.join() === '6,7' ? t('weekends') : list.map((d) => days[d - 1]?.short).join(', ');
      return t('onDays', { days: label, time: task.dueTime });
    }
    if (task.scheduleType === 'weekly_quota') {
      return t('timesAWeek', { count: task.timesPerWeek ?? 1, day: days[(task.daysOfWeek?.[0] ?? 7) - 1]?.short ?? '', time: task.dueTime });
    }
    if (task.scheduleType === 'once') return t('onceOn', { date: formatDay(task.startDate ?? '', locale, 'short'), time: task.dueTime });
    if (task.scheduleType === 'monthly') {
      return task.dayOfMonth === 31 ? t('monthlyLast', { time: task.dueTime }) : t('monthlyOn', { day: task.dayOfMonth ?? 1, time: task.dueTime });
    }
    if (task.scheduleType === 'yearly') {
      // 2028 is a leap year, so 29 February can be written out.
      const date = `2028-${String(task.monthOfYear ?? 1).padStart(2, '0')}-${String(task.dayOfMonth ?? 1).padStart(2, '0')}`;
      return t('yearlyOn', { date: formatDayMonth(date, locale, 'long'), time: task.dueTime });
    }
    if (task.scheduleType === 'every_n_days') return t('everyNDays', { count: task.intervalDays ?? 2, time: task.dueTime });
    return t('afterDone', { count: task.intervalDays ?? 1, time: task.dueTime });
  };
}
