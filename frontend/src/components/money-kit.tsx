'use client';

// Shared pieces of the Money pages: the section tabs, amount formatting in
// the person's currency, and the forecast chart.

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { niceScale, useWidth } from '@/components/charts';
import { useMe } from '@/components/me';
import type { MoneyOverview } from '@/lib/api';
import { formatMoney, formatMoneyShort } from '@/lib/money';
import { formatDay, formatDayMonth } from '@/lib/time';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/money', key: 'overview' },
  { href: '/money/spending', key: 'spending' },
  { href: '/money/accounts', key: 'accounts' },
  { href: '/money/bills', key: 'bills' },
] as const;

export function MoneyTabs() {
  const t = useTranslations('money.tabs');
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

/** Amount formatters in the given currency (or the person's), in the app's language. */
export function useMoneyFormat(currency?: string) {
  const me = useMe();
  const locale = useLocale();
  const code = currency ?? me.currency ?? 'INR';
  return {
    currency: code,
    money: (n: number) => formatMoney(n, code, locale),
    /** For estimates (a month's bills, a day's spending): paise or cents would be false precision. */
    whole: (n: number) => formatMoney(Math.round(n), code, locale),
    short: (n: number) => formatMoneyShort(n, code, locale),
  };
}

const H = 200;
const PAD = { top: 16, right: 12, bottom: 26, left: 56 };

/**
 * The money in spending accounts, day by day: a step line that drops on
 * bill days and jumps on paydays. The cushion is a labelled dashed line;
 * days below it are shaded and the first one is labelled with the
 * shortfall. Hover, or focus and use the arrow keys, for a day's details.
 */
export function ForecastChart({ data }: { data: MoneyOverview }) {
  const t = useTranslations('money.forecast');
  const locale = useLocale();
  const { money, short } = useMoneyFormat(data.currency);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const { days, events, cushion, shortfall, lowest } = data.forecast;
  const last = days.length - 1;

  const values = days.map((d) => d.balance);
  const { lo, hi, ticks } = niceScale(Math.min(0, cushion, ...values), Math.max(cushion, ...values, 1), 3);
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = H - PAD.top - PAD.bottom;
  // Each day gets a slot; its balance holds across the slot (a step).
  const x = (i: number) => PAD.left + (i / days.length) * plotW;
  const y = (v: number) => PAD.top + plotH - ((v - lo) / (hi - lo || 1)) * plotH;
  // A step: each day's balance runs flat across its slot, then drops or jumps.
  let path = '';
  days.forEach((d, i) => {
    path += `${i === 0 ? `M${x(0).toFixed(1)},` : ' V'}${y(d.balance).toFixed(1)} H${x(i + 1).toFixed(1)}`;
  });
  const eventsOn = (date: string) => events.filter((e) => e.date === date);
  const shortIndex = shortfall ? days.findIndex((d) => d.date === shortfall.date) : -1;

  function pick(event: PointerEvent<SVGSVGElement>) {
    const px = event.clientX - event.currentTarget.getBoundingClientRect().left;
    setActive(Math.min(last, Math.max(0, Math.floor(((px - PAD.left) / plotW) * days.length))));
  }
  function keys(event: KeyboardEvent<SVGSVGElement>) {
    const current = active ?? 0;
    const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.min(last, Math.max(0, next)));
  }

  const a = active;
  const tipLeft = a === null ? 0 : Math.min(Math.max(x(a + 0.5) - 96, 0), Math.max(0, width - 192));

  return (
    <div ref={ref} className="relative mt-4" style={{ height: H }}>
      {width > 0 ? (
        <svg
          width={width}
          height={H}
          role="img"
          aria-label={t('chartLabel', { days: last, amount: money(lowest.balance), date: formatDayMonth(lowest.date, locale) })}
          tabIndex={0}
          onPointerMove={pick}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive(0)}
          onBlur={() => setActive(null)}
          onKeyDown={keys}
          className="touch-pan-y rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={PAD.left} x2={PAD.left + plotW} y1={y(tick)} y2={y(tick)} stroke="var(--border)" strokeWidth={1} shapeRendering="crispEdges" />
              <text x={PAD.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle" className="fill-muted-foreground text-xs tabular-nums">
                {short(tick)}
              </text>
            </g>
          ))}
          {/* Days below the cushion, shaded between the line and the cushion. */}
          {days.map((d, i) =>
            d.balance < cushion ? (
              <rect key={d.date} x={x(i)} width={x(i + 1) - x(i)} y={y(cushion)} height={Math.max(0, y(d.balance) - y(cushion))} fill="var(--late-soft)" />
            ) : null,
          )}
          {lo < 0 ? <line x1={PAD.left} x2={PAD.left + plotW} y1={y(0)} y2={y(0)} stroke="var(--muted-foreground)" strokeWidth={1} shapeRendering="crispEdges" /> : null}
          {cushion > 0 ? (
            <g>
              <line x1={PAD.left} x2={PAD.left + plotW} y1={y(cushion)} y2={y(cushion)} stroke="var(--late)" strokeWidth={1.5} strokeDasharray="5 4" />
              <text x={PAD.left + plotW} y={y(cushion) - 6} textAnchor="end" className="fill-muted-foreground text-xs">
                {t('cushionLine', { amount: short(cushion) })}
              </text>
            </g>
          ) : null}
          {a !== null ? <line x1={x(a + 0.5)} x2={x(a + 0.5)} y1={PAD.top} y2={PAD.top + plotH} stroke="var(--muted-foreground)" strokeWidth={1} shapeRendering="crispEdges" /> : null}
          <path d={path} fill="none" stroke="var(--primary)" strokeWidth={2} strokeLinejoin="round" />
          {/* A dot on each day something comes in or goes out. */}
          {days.map((d, i) =>
            eventsOn(d.date).length > 0 ? <circle key={d.date} cx={x(i + 0.5)} cy={y(d.balance)} r={i === a ? 5 : 3.5} fill="var(--primary)" stroke="var(--background)" strokeWidth={1.5} /> : null,
          )}
          {shortfall && shortIndex >= 0 ? (
            <text x={Math.min(x(shortIndex), PAD.left + plotW - 4)} y={Math.min(y(days[shortIndex]!.balance) + 16, PAD.top + plotH - 4)} textAnchor={shortIndex > last / 2 ? 'end' : 'start'} className="fill-late-ink text-xs font-bold">
              {t('shortLabel', { amount: short(shortfall.amount) })}
            </text>
          ) : null}
          <text x={PAD.left} y={H - 6} className="fill-muted-foreground text-xs">
            {t('today')}
          </text>
          <text x={PAD.left + plotW} y={H - 6} textAnchor="end" className="fill-muted-foreground text-xs">
            {formatDayMonth(days[last]!.date, locale)}
          </text>
        </svg>
      ) : null}
      {a !== null ? (
        <span aria-live="polite" className="pointer-events-none absolute top-0 z-10 w-48 -translate-y-full rounded-lg border bg-popover px-2.5 py-1.5 text-popover-foreground shadow-sm" style={{ left: tipLeft }}>
          <span className="block font-bold tabular-nums">{money(days[a]!.balance)}</span>
          <span className="block text-xs text-muted-foreground">{formatDay(days[a]!.date, locale, 'short')}</span>
          {eventsOn(days[a]!.date).map((e) => (
            <span key={`${e.kind}-${e.title}-${e.dueDate}`} className="block truncate text-xs">
              {e.kind === 'income' ? '+' : '−'}
              {money(e.amount)} {e.title}
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
}
