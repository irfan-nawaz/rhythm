'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Plus, ReceiptText } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { FoodTabs, GroupSwitch, WeekNav, useKitchenGroup, useQuantityText } from '@/components/kitchen-kit';
import { BusyButton, EmptyState, ErrorNote, FormField, Loading, Meter, PageHeader, Sheet } from '@/components/kit';
import { useMe } from '@/components/me';
import { EntrySheet } from '@/components/money-sheets';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AISLES, api, errorMessage, type Aisle, type GroceriesResponse, type GroceryExtra, type GroceryItem, type MoneyEntriesResponse } from '@/lib/api';
import { AISLE_EMOJI, weekdayShort } from '@/lib/kitchen';
import { formatDay, mondayOf, nowIn } from '@/lib/time';
import { cn } from '@/lib/utils';

type Status = 'bought' | 'have' | 'need' | null;
type Selected = { kind: 'item'; item: GroceryItem } | { kind: 'extra'; extra: GroceryExtra };

const isDone = (i: GroceryItem) => i.state === 'bought' || i.state === 'have';

/**
 * The shopping list, added up from the week's plan and shared with the
 * group: whoever is at the shop ticks things off and everyone else sees it.
 * Ticked things move into the basket; staples like salt stay aside until
 * someone says they're running low.
 */
export function GroceriesView({ initialWeek }: { initialWeek: string | null }) {
  const t = useTranslations('kitchen.groceries');
  const locale = useLocale();
  const me = useMe();
  const queryClient = useQueryClient();
  const kitchen = useKitchenGroup();
  const group = kitchen.group;
  const [week, setWeek] = useState<string | null>(initialWeek ? mondayOf(initialWeek) : null);
  const key = ['kitchen', 'groceries', group?.id, week ?? 'default'];
  const groceries = useQuery({
    queryKey: key,
    queryFn: () => api.get<GroceriesResponse>(`/api/groups/${group!.id}/groceries${week ? `?week=${week}` : ''}`),
    enabled: !!group,
  });
  const [selected, setSelected] = useState<Selected | null>(null);
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState(false);
  const money = useQuery({ queryKey: ['money', 'entries', 'for-groceries'], queryFn: () => api.get<MoneyEntriesResponse>('/api/money/entries'), enabled: paying });

  // Ticks show at once; the list refetches after, and on failure goes back.
  const optimistic = (change: (data: GroceriesResponse) => GroceriesResponse): { before?: GroceriesResponse } => {
    const before = queryClient.getQueryData<GroceriesResponse>(key);
    if (before) queryClient.setQueryData(key, change(before));
    return { before };
  };
  const settle = {
    onError: (err: unknown, _vars: unknown, context: { before?: GroceriesResponse } | undefined) => {
      if (context?.before) queryClient.setQueryData(key, context.before);
      toast.error(errorMessage(err));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['kitchen', 'groceries'] }),
  };
  const check = useMutation({
    mutationFn: ({ item, status }: { item: GroceryItem; status: Status }) => api.put(`/api/groups/${group!.id}/groceries/checks`, { week: groceries.data!.week.start, key: item.key, status }),
    onMutate: ({ item, status }) =>
      optimistic((d) => ({
        ...d,
        items: d.items.map((i) => (i.key === item.key ? { ...i, state: status === 'bought' || status === 'have' ? status : 'todo', checkedBy: me.name } : i)),
      })),
    ...settle,
  });
  const extra = useMutation({
    mutationFn: ({ id, bought }: { id: string; bought: boolean }) => api.patch(`/api/grocery-extras/${id}`, { bought }),
    onMutate: ({ id, bought }) => optimistic((d) => ({ ...d, extras: d.extras.map((e) => (e.id === id ? { ...e, bought } : e)) })),
    ...settle,
  });
  const staple = useMutation({
    mutationFn: ({ name, value }: { name: string; value: boolean }) => api.put(`/api/groups/${group!.id}/pantry-staples`, { name, staple: value }),
    onSuccess: (_data, { name, value }) => toast.success(value ? t('stapleOn', { name }) : t('stapleOff', { name })),
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['kitchen', 'groceries'] }),
  });

  const changeWeek = (start: string) => {
    setWeek(start);
    window.history.replaceState(null, '', `/food/groceries?week=${start}`);
  };

  const header = (
    <>
      <PageHeader
        title={t('title')}
        action={
          <Button onClick={() => setAdding(true)} disabled={!groceries.data}>
            <Plus aria-hidden />
            {t('add')}
          </Button>
        }
      />
      <FoodTabs />
    </>
  );
  if (kitchen.pending || (group && groceries.isPending)) return (<>{header}<Loading /></>);
  if (kitchen.error) return (<>{header}<ErrorNote message={errorMessage(kitchen.error)} onRetry={kitchen.retry} /></>);
  if (!group) return header;
  if (groceries.isError) return (<>{header}<ErrorNote message={errorMessage(groceries.error)} onRetry={() => groceries.refetch()} /></>);

  const data = groceries.data!;
  const { start, end, from, today } = data.week;
  const onList = data.items.filter((i) => i.state === 'todo' || i.state === 'more');
  const done = data.items.filter(isDone);
  const staples = data.items.filter((i) => i.state === 'staple');
  const extrasLeft = data.extras.filter((e) => !e.bought);
  const extrasDone = data.extras.filter((e) => e.bought);
  const total = onList.length + done.length + data.extras.length;
  const doneCount = done.length + extrasDone.length;
  const toggle = (item: GroceryItem) => check.mutate({ item, status: isDone(item) ? null : 'bought' });
  const nothing = data.items.length === 0 && data.extras.length === 0;

  return (
    <>
      {header}
      <GroupSwitch groups={kitchen.groups} value={group.id} onChange={kitchen.select} />
      <WeekNav start={start} today={today} onChange={changeWeek} min={mondayOf(nowIn(me.timezone).date)} />

      {nothing ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyDescription')}>
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link href={`/food/plan?week=${start}`}>{t('planMeals')}</Link>
            </Button>
            <Button variant="outline" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              {t('add')}
            </Button>
          </div>
        </EmptyState>
      ) : (
        <>
          <section aria-label={t('progressLabel')} className="rounded-3xl bg-muted p-5">
            <p className="text-2xl font-bold">{t('progress', { done: doneCount, total })}</p>
            <div className="mt-3">
              <Meter value={doneCount} goal={Math.max(total, 1)} color="var(--done)" label={t('progressLabel')} />
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              {from > start
                ? t('coversFrom', { count: data.plannedMeals, from: formatDay(from, locale, 'short'), to: formatDay(end, locale, 'short') })
                : t('coversWeek', { count: data.plannedMeals })}
            </p>
          </section>

          {onList.length + extrasLeft.length === 0 ? (
            <p className="mt-8 rounded-2xl border border-dashed p-5 text-center font-semibold">{t('allDone')}</p>
          ) : (
            AISLES.map((aisle) => {
              const items = onList.filter((i) => i.aisle === aisle);
              const extras = extrasLeft.filter((e) => e.aisle === aisle);
              if (items.length + extras.length === 0) return null;
              return (
                <AisleSection key={aisle} aisle={aisle}>
                  {items.map((i) => (
                    <ItemRow key={i.key} item={i} onToggle={() => toggle(i)} onOpen={() => setSelected({ kind: 'item', item: i })} />
                  ))}
                  {extras.map((e) => (
                    <ExtraRow key={e.id} extra={e} onToggle={() => extra.mutate({ id: e.id, bought: true })} onOpen={() => setSelected({ kind: 'extra', extra: e })} />
                  ))}
                </AisleSection>
              );
            })
          )}

          {doneCount > 0 ? (
            <Collapsible title={t('basket', { count: doneCount })} defaultOpen={onList.length + extrasLeft.length === 0}>
              {done.map((i) => (
                <ItemRow key={i.key} item={i} onToggle={() => toggle(i)} onOpen={() => setSelected({ kind: 'item', item: i })} />
              ))}
              {extrasDone.map((e) => (
                <ExtraRow key={e.id} extra={e} onToggle={() => extra.mutate({ id: e.id, bought: false })} onOpen={() => setSelected({ kind: 'extra', extra: e })} />
              ))}
            </Collapsible>
          ) : null}

          {staples.length > 0 ? (
            <Collapsible title={t('staples', { count: staples.length })} hint={t('staplesHint')}>
              {staples.map((i) => (
                <StapleRow key={i.key} item={i} onNeed={() => check.mutate({ item: i, status: 'need' })} onOpen={() => setSelected({ kind: 'item', item: i })} />
              ))}
            </Collapsible>
          ) : null}

          <div className="mt-10 flex justify-center">
            <Button variant="outline" onClick={() => setPaying(true)}>
              <ReceiptText aria-hidden />
              {t('logCost')}
            </Button>
          </div>
        </>
      )}

      <ItemSheet
        selected={selected}
        onClose={() => setSelected(null)}
        onStatus={(item, status) => {
          check.mutate({ item, status });
          setSelected(null);
        }}
        onStaple={(item, value) => {
          staple.mutate({ name: item.name, value });
          setSelected(null);
        }}
        onExtraBought={(e, bought) => {
          extra.mutate({ id: e.id, bought });
          setSelected(null);
        }}
      />
      <AddExtraSheet open={adding} onOpenChange={setAdding} groupId={group.id} week={start} />
      {money.data ? (
        <EntrySheet
          open={paying}
          onOpenChange={setPaying}
          entry={null}
          accounts={money.data.accounts}
          mainAccountId={money.data.mainAccountId}
          currency={money.data.currency}
          today={money.data.today}
        />
      ) : null}
    </>
  );
}

function AisleSection({ aisle, children }: { aisle: Aisle; children: ReactNode }) {
  const t = useTranslations('kitchen.aisles');
  return (
    <section aria-labelledby={`aisle-${aisle}`} className="mt-8">
      <h2 id={`aisle-${aisle}`} className="mb-1 flex items-center gap-2 font-bold">
        <span aria-hidden>{AISLE_EMOJI[aisle]}</span>
        {t(aisle)}
      </h2>
      <ul className="divide-y">{children}</ul>
    </section>
  );
}

function Collapsible({ title, hint, defaultOpen, children }: { title: string; hint?: string; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <details open={defaultOpen} className="group mt-8">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl font-bold outline-none focus-visible:ring-3 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span>
          {title}
          {hint ? <span className="block text-sm font-normal text-muted-foreground">{hint}</span> : null}
        </span>
        <ChevronDown aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <ul className="divide-y">{children}</ul>
    </details>
  );
}

function Tick({ checked, label, onClick }: { checked: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} onClick={onClick} className="flex size-12 shrink-0 items-center justify-center rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring">
      <span className={cn('flex size-7 items-center justify-center rounded-lg border-2 transition-colors', checked ? 'border-done bg-done text-background' : 'border-muted-foreground/50')}>
        {checked ? <Check aria-hidden className="size-5" strokeWidth={3} /> : null}
      </span>
    </button>
  );
}

function ItemRow({ item, onToggle, onOpen }: { item: GroceryItem; onToggle: () => void; onOpen: () => void }) {
  const t = useTranslations('kitchen.groceries');
  const quantity = useQuantityText();
  const done = isDone(item);
  const amount = quantity.parts(item.parts, item.toTaste);
  const detail =
    item.state === 'more'
      ? t('moreNeeded', { covered: quantity.parts(item.coveredParts, false) })
      : item.state === 'bought'
        ? item.checkedBy
          ? t('boughtBy', { name: item.checkedBy })
          : t('bought')
        : item.state === 'have'
          ? t('atHome')
          : item.staple
            ? t('runningLow')
            : item.sources.map((s) => s.title).join(', ');
  return (
    <li className="flex items-center gap-1">
      <Tick checked={done} label={t('tick', { name: item.name })} onClick={onToggle} />
      <button type="button" onClick={onOpen} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pr-1 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate font-semibold', done && 'text-muted-foreground line-through decoration-2')}>{item.name}</span>
          <span className={cn('block truncate text-sm', item.state === 'more' ? 'font-semibold text-late-ink' : 'text-muted-foreground')}>{detail}</span>
        </span>
        <span className={cn('shrink-0 text-right font-semibold tabular-nums', done && 'text-muted-foreground')}>{amount}</span>
      </button>
    </li>
  );
}

function ExtraRow({ extra, onToggle, onOpen }: { extra: GroceryExtra; onToggle: () => void; onOpen: () => void }) {
  const t = useTranslations('kitchen.groceries');
  return (
    <li className="flex items-center gap-1">
      <Tick checked={extra.bought} label={t('tick', { name: extra.name })} onClick={onToggle} />
      <button type="button" onClick={onOpen} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pr-1 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate font-semibold', extra.bought && 'text-muted-foreground line-through decoration-2')}>{extra.name}</span>
          <span className="block truncate text-sm text-muted-foreground">{[extra.note, extra.addedBy ? t('addedBy', { name: extra.addedBy }) : null].filter(Boolean).join(', ')}</span>
        </span>
      </button>
    </li>
  );
}

function StapleRow({ item, onNeed, onOpen }: { item: GroceryItem; onNeed: () => void; onOpen: () => void }) {
  const t = useTranslations('kitchen.groceries');
  return (
    <li className="flex items-center gap-2">
      <button type="button" onClick={onOpen} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{item.name}</span>
          <span className="block truncate text-sm text-muted-foreground">{t('usedIn', { recipes: item.sources.map((s) => s.title).join(', ') })}</span>
        </span>
      </button>
      <Button variant="outline" size="sm" className="shrink-0" onClick={onNeed}>
        {t('needIt')}
      </Button>
    </li>
  );
}

/** An item's details: which meals need it, and what you can do with it. */
function ItemSheet({
  selected,
  onClose,
  onStatus,
  onStaple,
  onExtraBought,
}: {
  selected: Selected | null;
  onClose: () => void;
  onStatus: (item: GroceryItem, status: Status) => void;
  onStaple: (item: GroceryItem, value: boolean) => void;
  onExtraBought: (extra: GroceryExtra, bought: boolean) => void;
}) {
  const t = useTranslations('kitchen.groceries');
  const locale = useLocale();
  const quantity = useQuantityText();
  const open = selected !== null;
  if (selected?.kind === 'extra') return <ExtraSheet key={selected.extra.id} extra={selected.extra} onClose={onClose} onBought={onExtraBought} />;
  const item = selected?.item;
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()} title={item?.name ?? ''} description={item ? quantity.parts(item.parts, item.toTaste) || undefined : undefined}>
      {item ? (
        <div className="flex flex-col gap-5">
          {item.sources.length > 0 ? (
            <section>
              <h3 className="mb-1 font-semibold">{t('neededFor')}</h3>
              <ul className="flex flex-col gap-1">
                {item.sources.map((s) => (
                  <li key={s.recipeId} className="flex items-center gap-2">
                    <span aria-hidden>{s.emoji ?? '🍽️'}</span>
                    <span className="font-semibold">{s.title}</span>
                    <span className="text-muted-foreground">{s.days.map((d) => weekdayShort(d, locale)).join(', ')}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {item.state === 'more' ? <p className="rounded-xl bg-late-soft px-3 py-2 text-late-ink">{t('moreExplained', { covered: quantity.parts(item.coveredParts, false), more: quantity.parts(item.parts, false) })}</p> : null}
          <div className="flex flex-col gap-2">
            {isDone(item) ? (
              <Button variant="outline" onClick={() => onStatus(item, null)}>
                {t('putBack')}
              </Button>
            ) : item.state === 'staple' ? (
              <Button onClick={() => onStatus(item, 'need')}>{t('needIt')}</Button>
            ) : (
              <>
                <Button onClick={() => onStatus(item, 'bought')}>{t('markBought')}</Button>
                <Button variant="outline" onClick={() => onStatus(item, 'have')}>
                  {t('markHave')}
                </Button>
              </>
            )}
            {item.staple ? (
              <Button variant="ghost" onClick={() => onStaple(item, false)}>
                {t('notStaple')}
              </Button>
            ) : (
              <Button variant="ghost" onClick={() => onStaple(item, true)}>
                {t('makeStaple')}
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}

function ExtraSheet({ extra, onClose, onBought }: { extra: GroceryExtra; onClose: () => void; onBought: (extra: GroceryExtra, bought: boolean) => void }) {
  const t = useTranslations('kitchen.groceries');
  const queryClient = useQueryClient();
  const [name, setName] = useState(extra.name);
  const [note, setNote] = useState(extra.note ?? '');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['kitchen', 'groceries'] });
  const save = useMutation({
    mutationFn: () => api.patch(`/api/grocery-extras/${extra.id}`, { name: name.trim(), note: note.trim() || null }),
    onSuccess: () => {
      void refresh();
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/grocery-extras/${extra.id}`),
    onSuccess: () => {
      toast.success(t('removed', { name: extra.name }));
      void refresh();
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim()) save.mutate();
  }
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={extra.name}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <FormField label={t('itemName')}>{(id) => <Input id={id} value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />}</FormField>
        <FormField label={t('itemNote')}>{(id) => <Input id={id} value={note} maxLength={80} onChange={(e) => setNote(e.target.value)} placeholder={t('itemNotePlaceholder')} />}</FormField>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="button" variant="outline" onClick={() => onBought(extra, !extra.bought)}>
          {extra.bought ? t('putBack') : t('markBought')}
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BusyButton type="button" variant="ghost" className="text-destructive" onClick={() => remove.mutate()} busy={remove.isPending}>
            {t('removeItem')}
          </BusyButton>
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}

/** Things to buy that aren't in a recipe. Stays open to add several in a row. */
function AddExtraSheet({ open, onOpenChange, groupId, week }: { open: boolean; onOpenChange: (open: boolean) => void; groupId: string; week: string }) {
  const t = useTranslations('kitchen.groceries');
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      setName('');
      setNote('');
      setError(null);
    }
  }, [open]);
  const add = useMutation({
    mutationFn: () => api.post(`/api/groups/${groupId}/groceries/extras`, { week, name: name.trim(), note: note.trim() || null }),
    onSuccess: () => {
      toast.success(t('added', { name: name.trim() }));
      setName('');
      setNote('');
      input.current?.focus();
      void queryClient.invalidateQueries({ queryKey: ['kitchen', 'groceries'] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError(t('nameNeeded'));
    add.mutate();
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('addTitle')} description={t('addDescription')}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <FormField label={t('itemName')}>{(id) => <Input ref={input} id={id} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t('itemPlaceholder')} autoFocus />}</FormField>
        <FormField label={t('itemNote')}>{(id) => <Input id={id} value={note} maxLength={80} onChange={(e) => setNote(e.target.value)} placeholder={t('itemNotePlaceholder')} />}</FormField>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('done')}
          </Button>
          <BusyButton type="submit" busy={add.isPending}>
            {t('addButton')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}
