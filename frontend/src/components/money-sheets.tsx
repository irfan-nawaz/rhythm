'use client';

// The forms of the Money pages, each in a sheet. Everything here is the
// person's own; saving refreshes every money query.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { BusyButton, DayPicker, FormField, Segmented, Sheet, SwitchRow } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  ACCOUNT_KINDS,
  ASSET_CLASSES,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  api,
  errorMessage,
  type AccountKind,
  type AssetClass,
  type ExpenseCategory,
  type IncomeSchedule,
  type MoneyAccount,
  type MoneyCategory,
  type MoneyEntry,
  type MoneyGoal,
  type MoneyIncome,
} from '@/lib/api';
import { CATEGORY_EMOJI, DEFAULT_CLASS, SPENDABLE_KINDS, currencySymbol, parseAmount } from '@/lib/money';
import { cn } from '@/lib/utils';

type Account = { id: string; name: string; spendable: boolean };

function useRefreshMoney() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['money'] });
}

function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-destructive">
      {error}
    </p>
  ) : null;
}

/** A money input with the currency symbol in front. Accepts "1,24,000" or "1240.50". */
export function AmountInput({ id, value, onChange, currency, large, required, allowNegative }: { id: string; value: string; onChange: (v: string) => void; currency: string; large?: boolean; required?: boolean; allowNegative?: boolean }) {
  const locale = useLocale();
  return (
    <div className="relative">
      <span aria-hidden className={cn('pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-semibold text-muted-foreground', large && 'text-xl')}>
        {currencySymbol(currency, locale)}
      </span>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(allowNegative ? /[^\d.,-]/g : /[^\d.,]/g, ''))}
        className={cn('pl-9 tabular-nums', large && 'h-14 pl-10 text-2xl font-bold')}
      />
    </div>
  );
}

/** Pick one category: a grid of chips that works as a radio group. */
function CategoryPicker({ value, onChange, options, label }: { value: MoneyCategory; onChange: (c: MoneyCategory) => void; options: readonly MoneyCategory[]; label: string }) {
  const t = useTranslations('money.categories');
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {options.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          onClick={() => onChange(c)}
          className={cn(
            'flex min-h-11 items-center gap-2 rounded-xl border px-3 text-left text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring',
            value === c ? 'border-foreground bg-foreground text-background' : 'hover:bg-muted',
          )}
        >
          <span aria-hidden>{CATEGORY_EMOJI[c]}</span>
          <span className="truncate">{t(c)}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- spending

export function EntrySheet({
  open,
  onOpenChange,
  entry,
  accounts,
  mainAccountId,
  currency,
  today,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: MoneyEntry | null;
  accounts: Account[];
  mainAccountId: string | null;
  currency: string;
  today: string;
}) {
  const t = useTranslations('money.spending');
  const refresh = useRefreshMoney();
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<MoneyCategory>('groceries');
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setKind(entry?.kind ?? 'expense');
    setAmount(entry ? String(entry.amount) : '');
    setCategory(entry?.category ?? 'groceries');
    setAccountId(entry ? (entry.accountId ?? '') : (mainAccountId ?? ''));
    setDate(entry?.spentOn ?? today);
    setNote(entry?.note ?? '');
    setError(null);
  }, [open, entry, mainAccountId, today]);

  const switchKind = (k: 'expense' | 'income') => {
    setKind(k);
    setCategory(k === 'expense' ? 'groceries' : 'salary');
  };

  const save = useMutation({
    mutationFn: () => {
      const body = { kind, amount: parseAmount(amount), category, note: note || null, date, accountId: accountId || null };
      return entry ? api.patch(`/api/money/entries/${entry.id}`, body) : api.post('/api/money/entries', body);
    },
    onSuccess: () => {
      toast.success(entry ? t('savedToast') : t('added'));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/money/entries/${entry!.id}`),
    onSuccess: () => {
      toast.success(t('deleted'));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!parseAmount(amount) || parseAmount(amount)! <= 0) return setError(t('amountNeeded'));
    save.mutate();
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={entry ? t('editTitle') : t('addTitle')}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        {!entry?.taskId ? (
          <Segmented
            label={t('kindLabel')}
            value={kind}
            onChange={switchKind}
            options={[
              { value: 'expense', label: t('kindExpense') },
              { value: 'income', label: t('kindIncome') },
            ]}
          />
        ) : (
          <p className="rounded-xl bg-muted px-3 py-2 text-sm text-muted-foreground">{t('fromBill')}</p>
        )}
        <FormField label={t('amount')}>{(id) => <AmountInput id={id} value={amount} onChange={setAmount} currency={currency} large required />}</FormField>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-semibold">{t('category')}</legend>
          <CategoryPicker value={category} onChange={setCategory} options={kind === 'expense' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES} label={t('category')} />
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={kind === 'expense' ? t('account') : t('accountIncome')}>
            {(id) => (
              <NativeSelect id={id} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <NativeSelectOption value="">{t('accountNone')}</NativeSelectOption>
                {accounts.map((a) => (
                  <NativeSelectOption key={a.id} value={a.id}>
                    {a.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label={t('date')}>{(id) => <Input id={id} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} required />}</FormField>
        </div>
        <FormField label={t('note')}>{(id) => <Input id={id} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder={t('notePlaceholder')} />}</FormField>
        <ErrorText error={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          {entry && !entry.taskId ? (
            <BusyButton type="button" variant="ghost" className="text-destructive" onClick={() => remove.mutate()} busy={remove.isPending}>
              {t('delete')}
            </BusyButton>
          ) : (
            <span />
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}

export function BudgetSheet({ open, onOpenChange, category, current, currency }: { open: boolean; onOpenChange: (open: boolean) => void; category: ExpenseCategory | null; current: number | null; currency: string }) {
  const t = useTranslations('money.spending');
  const tc = useTranslations('money.categories');
  const refresh = useRefreshMoney();
  const [limit, setLimit] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setLimit(current ? String(current) : '');
      setError(null);
    }
  }, [open, current]);
  const save = useMutation({
    mutationFn: (monthlyLimit: number | null) => api.put(`/api/money/budgets/${category}`, { monthlyLimit }),
    onSuccess: () => {
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  if (!category) return null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('budgetFor', { category: tc(category) })}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(parseAmount(limit));
        }}
        className="flex flex-col gap-5"
      >
        <FormField label={t('monthlyLimit')} hint={t('budgetHint')}>
          {(id) => <AmountInput id={id} value={limit} onChange={setLimit} currency={currency} large />}
        </FormField>
        <ErrorText error={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          {current ? (
            <BusyButton type="button" variant="ghost" onClick={() => save.mutate(null)} busy={save.isPending}>
              {t('removeBudget')}
            </BusyButton>
          ) : (
            <span />
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------- accounts

export function AccountSheet({ open, onOpenChange, account, currency }: { open: boolean; onOpenChange: (open: boolean) => void; account: MoneyAccount | null; currency: string }) {
  const t = useTranslations('money.accounts');
  const tk = useTranslations('money.kinds');
  const tcl = useTranslations('money.classes');
  const refresh = useRefreshMoney();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<AccountKind>('bank');
  const [assetClass, setAssetClass] = useState<AssetClass>('cash');
  const [spendable, setSpendable] = useState(true);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(account?.name ?? '');
    setKind(account?.kind ?? 'bank');
    setAssetClass(account?.assetClass ?? 'cash');
    setSpendable(account?.spendable ?? true);
    setValue('');
    setError(null);
  }, [open, account]);

  const changeKind = (k: AccountKind) => {
    setKind(k);
    setAssetClass(DEFAULT_CLASS[k]);
    setSpendable(SPENDABLE_KINDS.includes(k));
  };

  const save = useMutation({
    mutationFn: () => {
      const body = { name, kind, assetClass, spendable };
      if (account) return api.patch(`/api/money/accounts/${account.id}`, body);
      const balance = parseAmount(value);
      return api.post('/api/money/accounts', balance === null ? body : { ...body, balance });
    },
    onSuccess: () => {
      toast.success(account ? t('saved') : t('added'));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const archive = useMutation({
    mutationFn: () => api.patch(`/api/money/accounts/${account!.id}`, { archived: !account!.archived }),
    onSuccess: () => {
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={account ? t('editTitle') : t('newTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="flex flex-col gap-5"
      >
        <FormField label={t('name')}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder={t('namePlaceholder')} />}</FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('kind')}>
            {(id) => (
              <NativeSelect id={id} value={kind} onChange={(e) => changeKind(e.target.value as AccountKind)}>
                {ACCOUNT_KINDS.map((k) => (
                  <NativeSelectOption key={k} value={k}>
                    {tk(k)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label={t('class')}>
            {(id) => (
              <NativeSelect id={id} value={assetClass} onChange={(e) => setAssetClass(e.target.value as AssetClass)}>
                {ASSET_CLASSES.map((c) => (
                  <NativeSelectOption key={c} value={c}>
                    {tcl(c)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
        {!account ? (
          <FormField label={t('valueToday')} hint={t('valueHint')}>
            {(id) => <AmountInput id={id} value={value} onChange={setValue} currency={currency} allowNegative />}
          </FormField>
        ) : null}
        <SwitchRow checked={spendable} onChange={setSpendable} label={t('spendable')} description={t('spendableDescription')} />
        <ErrorText error={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          {account ? (
            <BusyButton type="button" variant="ghost" onClick={() => archive.mutate()} busy={archive.isPending}>
              {account.archived ? t('unarchive') : t('archive')}
            </BusyButton>
          ) : (
            <span />
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}

/** "It says ₹1,24,000 today": a new value for one account. */
export function BalanceSheet({ open, onOpenChange, account, currency }: { open: boolean; onOpenChange: (open: boolean) => void; account: MoneyAccount | null; currency: string }) {
  const t = useTranslations('money.accounts');
  const refresh = useRefreshMoney();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open && account) {
      setValue(String(account.value));
      setError(null);
    }
  }, [open, account]);
  const save = useMutation({
    mutationFn: () => api.post(`/api/money/accounts/${account!.id}/balance`, { balance: parseAmount(value) }),
    onSuccess: () => {
      toast.success(t('updatedToast', { name: account!.name }));
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  if (!account) return null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('updateTitle', { name: account.name })} description={t('updateDescription')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (parseAmount(value) === null) return setError(t('valueNeeded'));
          save.mutate();
        }}
        className="flex flex-col gap-5"
      >
        <FormField label={t('valueToday')}>{(id) => <AmountInput id={id} value={value} onChange={setValue} currency={currency} large allowNegative required />}</FormField>
        <ErrorText error={error} />
        <BusyButton type="submit" busy={save.isPending} className="self-end">
          {t('save')}
        </BusyButton>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------- goals

export function GoalSheet({ open, onOpenChange, goal, accounts, currency, today }: { open: boolean; onOpenChange: (open: boolean) => void; goal: MoneyGoal | null; accounts: { id: string; name: string }[]; currency: string; today: string }) {
  const t = useTranslations('money.goals');
  const refresh = useRefreshMoney();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const [target, setTarget] = useState('');
  const [date, setDate] = useState('');
  const [accountId, setAccountId] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(goal?.name ?? '');
    setEmoji(goal?.emoji ?? '');
    setTarget(goal ? String(goal.targetAmount) : '');
    setDate(goal?.targetDate ?? '');
    setAccountId(goal?.accountId ?? '');
    setSaved(goal ? String(goal.savedAmount) : '');
    setError(null);
  }, [open, goal]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        emoji: emoji || null,
        targetAmount: parseAmount(target),
        targetDate: date || null,
        accountId: accountId || null,
        savedAmount: accountId ? undefined : (parseAmount(saved) ?? 0),
      };
      return goal ? api.patch(`/api/money/goals/${goal.id}`, body) : api.post('/api/money/goals', body);
    },
    onSuccess: () => {
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/money/goals/${goal!.id}`),
    onSuccess: () => {
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={goal ? t('editTitle') : t('newTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!parseAmount(target)) return setError(t('targetNeeded'));
          save.mutate();
        }}
        className="flex flex-col gap-5"
      >
        <div className="grid grid-cols-[5rem_1fr] gap-3">
          <FormField label={t('emoji')}>{(id) => <Input id={id} value={emoji} onChange={(e) => setEmoji(e.target.value)} maxLength={8} className="text-center text-xl" placeholder="🏖️" />}</FormField>
          <FormField label={t('name')}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder={t('namePlaceholder')} />}</FormField>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('target')}>{(id) => <AmountInput id={id} value={target} onChange={setTarget} currency={currency} required />}</FormField>
          <FormField label={t('by')}>{(id) => <Input id={id} type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />}</FormField>
        </div>
        <FormField label={t('account')} hint={t('accountHint')}>
          {(id) => (
            <NativeSelect id={id} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <NativeSelectOption value="">{t('accountNone')}</NativeSelectOption>
              {accounts.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>
                  {a.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {!accountId ? <FormField label={t('saved')}>{(id) => <AmountInput id={id} value={saved} onChange={setSaved} currency={currency} />}</FormField> : null}
        <ErrorText error={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          {goal ? (
            <BusyButton type="button" variant="ghost" className="text-destructive" onClick={() => remove.mutate()} busy={remove.isPending}>
              {t('delete')}
            </BusyButton>
          ) : (
            <span />
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------- income

const INCOME_SCHEDULES: IncomeSchedule[] = ['monthly', 'weekly', 'every_n_days', 'yearly', 'once'];
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function IncomeSheet({ open, onOpenChange, income, accounts, currency, today }: { open: boolean; onOpenChange: (open: boolean) => void; income: MoneyIncome | null; accounts: Account[]; currency: string; today: string }) {
  const t = useTranslations('money.income');
  const locale = useLocale();
  const refresh = useRefreshMoney();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [scheduleType, setScheduleType] = useState<IncomeSchedule>('monthly');
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([5]);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [monthOfYear, setMonthOfYear] = useState(4);
  const [intervalDays, setIntervalDays] = useState('14');
  const [startDate, setStartDate] = useState(today);
  const [accountId, setAccountId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(income?.name ?? '');
    setAmount(income ? String(income.amount) : '');
    setScheduleType(income?.scheduleType ?? 'monthly');
    setDaysOfWeek(income?.daysOfWeek ?? [5]);
    setDayOfMonth(income?.dayOfMonth ?? 1);
    setMonthOfYear(income?.monthOfYear ?? 4);
    setIntervalDays(String(income?.intervalDays ?? 14));
    setStartDate(income?.startDate ?? today);
    setAccountId(income?.accountId ?? accounts.find((a) => a.spendable)?.id ?? '');
    setError(null);
  }, [open, income, accounts, today]);

  const save = useMutation({
    mutationFn: () => {
      const body = { name, amount: parseAmount(amount), scheduleType, daysOfWeek, dayOfMonth, monthOfYear, intervalDays: Number(intervalDays), startDate, accountId: accountId || null };
      return income ? api.patch(`/api/money/income/${income.id}`, body) : api.post('/api/money/income', body);
    },
    onSuccess: () => {
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/money/income/${income!.id}`),
    onSuccess: () => {
      refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const monthNames = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2028, i, 1, 12))));

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={income ? t('editTitle') : t('newTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!parseAmount(amount)) return setError(t('amountNeeded'));
          save.mutate();
        }}
        className="flex flex-col gap-5"
      >
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('name')}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder={t('namePlaceholder')} />}</FormField>
          <FormField label={t('amount')}>{(id) => <AmountInput id={id} value={amount} onChange={setAmount} currency={currency} required />}</FormField>
        </div>
        <FormField label={t('repeats')}>
          {(id) => (
            <NativeSelect id={id} value={scheduleType} onChange={(e) => setScheduleType(e.target.value as IncomeSchedule)}>
              {INCOME_SCHEDULES.map((s) => (
                <NativeSelectOption key={s} value={s}>
                  {t(`schedules.${s}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {scheduleType === 'weekly' ? <DayPicker value={daysOfWeek} onChange={setDaysOfWeek} /> : null}
        {scheduleType === 'monthly' ? (
          <FormField label={t('dayOfMonth')}>
            {(id) => (
              <NativeSelect id={id} value={dayOfMonth} onChange={(e) => setDayOfMonth(Number(e.target.value))}>
                {Array.from({ length: 31 }, (_, i) => (
                  <NativeSelectOption key={i + 1} value={i + 1}>
                    {i + 1}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        ) : null}
        {scheduleType === 'yearly' ? (
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <FormField label={t('month')}>
              {(id) => (
                <NativeSelect id={id} value={monthOfYear} onChange={(e) => {
                  const m = Number(e.target.value);
                  setMonthOfYear(m);
                  setDayOfMonth((d) => Math.min(d, DAYS_IN_MONTH[m - 1]!));
                }}>
                  {monthNames.map((n, i) => (
                    <NativeSelectOption key={n} value={i + 1}>
                      {n}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label={t('day')}>
              {(id) => (
                <NativeSelect id={id} value={dayOfMonth} onChange={(e) => setDayOfMonth(Number(e.target.value))}>
                  {Array.from({ length: DAYS_IN_MONTH[monthOfYear - 1]! }, (_, i) => (
                    <NativeSelectOption key={i + 1} value={i + 1}>
                      {i + 1}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
          </div>
        ) : null}
        {scheduleType === 'every_n_days' || scheduleType === 'once' ? (
          <div className="grid grid-cols-2 gap-3">
            {scheduleType === 'every_n_days' ? (
              <FormField label={t('everyHowMany')}>{(id) => <Input id={id} type="number" inputMode="numeric" min={2} max={365} value={intervalDays} onChange={(e) => setIntervalDays(e.target.value)} required />}</FormField>
            ) : null}
            <FormField label={scheduleType === 'once' ? t('date') : t('startingOn')}>{(id) => <Input id={id} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />}</FormField>
          </div>
        ) : null}
        <FormField label={t('account')}>
          {(id) => (
            <NativeSelect id={id} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <NativeSelectOption value="">{t('accountNone')}</NativeSelectOption>
              {accounts.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>
                  {a.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <ErrorText error={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          {income ? (
            <BusyButton type="button" variant="ghost" className="text-destructive" onClick={() => remove.mutate()} busy={remove.isPending}>
              {t('delete')}
            </BusyButton>
          ) : (
            <span />
          )}
          <BusyButton type="submit" busy={save.isPending}>
            {t('save')}
          </BusyButton>
        </div>
      </form>
    </Sheet>
  );
}
