'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { BusyButton, EmptyState, ErrorNote, FormField, Loading, PageHeader } from '@/components/kit';
import { MoneyTabs, useMoneyFormat } from '@/components/money-kit';
import { AccountSheet, AmountInput, BalanceSheet } from '@/components/money-sheets';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ASSET_CLASSES, api, errorMessage, type AssetClass, type MoneyAccount, type MoneyAccountsResponse, type Targets } from '@/lib/api';
import { CURRENCIES, parseAmount } from '@/lib/money';
import { cn } from '@/lib/utils';

/** Where the money is: accounts grouped by what they count as, their values, and the settings behind the forecast. */
export default function AccountsPage() {
  const t = useTranslations('money.accounts');
  const tcl = useTranslations('money.classes');
  const tk = useTranslations('money.kinds');
  const accounts = useQuery({ queryKey: ['money', 'accounts'], queryFn: () => api.get<MoneyAccountsResponse>('/api/money/accounts') });
  const { money } = useMoneyFormat(accounts.data?.currency);
  // undefined: closed; null: a new account.
  const [editing, setEditing] = useState<MoneyAccount | null | undefined>(undefined);
  const [updating, setUpdating] = useState<MoneyAccount | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const header = (
    <>
      <PageHeader
        title={t('title')}
        action={
          <Button onClick={() => setEditing(null)} disabled={!accounts.data}>
            <Plus aria-hidden />
            {t('add')}
          </Button>
        }
      />
      <MoneyTabs />
    </>
  );
  if (accounts.isPending) return (<>{header}<Loading /></>);
  if (accounts.isError) return (<>{header}<ErrorNote message={errorMessage(accounts.error)} onRetry={() => accounts.refetch()} /></>);

  const data = accounts.data;
  const open = data.accounts.filter((a) => !a.archived);
  const archived = data.accounts.filter((a) => a.archived);
  const groups = ASSET_CLASSES.map((c) => ({ assetClass: c, accounts: open.filter((a) => a.assetClass === c) })).filter((g) => g.accounts.length > 0);

  const row = (a: MoneyAccount) => (
    <li key={a.id} className="flex min-h-16 items-center gap-2 py-2">
      <button type="button" onClick={() => setEditing(a)} className="min-w-0 flex-1 rounded-xl py-1 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring">
        <span className="block truncate font-semibold">{a.name}</span>
        <span className={cn('block truncate text-sm', a.staleDays !== null && a.staleDays > 31 ? 'text-late-ink' : 'text-muted-foreground')}>
          {[tk(a.kind), a.spendable ? t('spendableShort') : null, a.staleDays === null ? t('never') : t('updated', { days: a.staleDays })].filter(Boolean).join(', ')}
        </span>
      </button>
      <span className={cn('shrink-0 font-bold tabular-nums', a.value < 0 && 'text-late-ink')}>{money(a.value)}</span>
      {!a.archived ? (
        <Button variant="outline" size="sm" onClick={() => setUpdating(a)} aria-label={t('updateTitle', { name: a.name })}>
          {t('update')}
        </Button>
      ) : null}
    </li>
  );

  return (
    <>
      {header}
      <p className="text-3xl font-bold tabular-nums">{money(data.netWorth)}</p>
      <p className="mb-6 text-sm text-muted-foreground">{t('netWorthHint')}</p>

      {open.length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyDescription')}>
          <Button onClick={() => setEditing(null)}>{t('add')}</Button>
        </EmptyState>
      ) : (
        groups.map((g) => (
          <section key={g.assetClass} aria-labelledby={`class-${g.assetClass}`} className="mb-6">
            <h2 id={`class-${g.assetClass}`} className="flex items-baseline justify-between gap-3 border-b pb-1 font-bold">
              <span>{tcl(g.assetClass)}</span>
              <span className="text-sm text-muted-foreground tabular-nums">{money(g.accounts.reduce((sum, a) => sum + a.value, 0))}</span>
            </h2>
            <ul className="divide-y">{g.accounts.map(row)}</ul>
          </section>
        ))
      )}
      {archived.length > 0 ? (
        <div className="mb-6">
          <Button variant="ghost" size="sm" onClick={() => setShowArchived(!showArchived)} aria-expanded={showArchived}>
            {t('archivedCount', { count: archived.length })}
          </Button>
          {showArchived ? <ul className="divide-y opacity-80">{archived.map(row)}</ul> : null}
        </div>
      ) : null}

      <Settings data={data} />

      <AccountSheet open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)} account={editing ?? null} currency={data.currency} />
      <BalanceSheet open={updating !== null} onOpenChange={(o) => !o && setUpdating(null)} account={updating} currency={data.currency} />
    </>
  );
}

/** Currency, where bills are paid from, the cushion, the emergency target and the target mix. */
function Settings({ data }: { data: MoneyAccountsResponse }) {
  const t = useTranslations('money.accounts');
  const tcl = useTranslations('money.classes');
  const locale = useLocale();
  const queryClient = useQueryClient();
  const s = data.settings;
  const [currency, setCurrency] = useState(s.currency);
  const [mainAccountId, setMainAccountId] = useState(s.mainAccountId ?? '');
  const [cushion, setCushion] = useState(String(s.cushion || ''));
  const [months, setMonths] = useState(s.emergencyMonths);
  const [targets, setTargets] = useState<Record<AssetClass, string>>(() => targetText(s.targets));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCurrency(s.currency);
    setMainAccountId(s.mainAccountId ?? '');
    setCushion(String(s.cushion || ''));
    setMonths(s.emergencyMonths);
    setTargets(targetText(s.targets));
  }, [s]);

  const filled = ASSET_CLASSES.filter((c) => targets[c].trim() !== '');
  const sum = filled.reduce((total, c) => total + Number(targets[c]), 0);
  const save = useMutation({
    mutationFn: () => {
      const mix = filled.length === 0 ? Object.fromEntries(ASSET_CLASSES.map((c) => [c, null])) : Object.fromEntries(ASSET_CLASSES.map((c) => [c, Number(targets[c] || 0)]));
      return api.patch('/api/money/settings', { currency, mainAccountId: mainAccountId || null, cushion: parseAmount(cushion) ?? 0, emergencyMonths: months, targets: mix });
    },
    onSuccess: () => {
      toast.success(t('settingsSaved'));
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['money'] });
      queryClient.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (filled.length > 0 && sum !== 100) return setError(t('targetSumError', { sum }));
    save.mutate();
  }

  const names = new Intl.DisplayNames(locale, { type: 'currency' });
  return (
    <section aria-labelledby="money-settings" className="mt-10 rounded-3xl border p-5">
      <h2 id="money-settings" className="text-lg font-bold">
        {t('settings')}
      </h2>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label={t('currency')}>
            {(id) => (
              <NativeSelect id={id} value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {[...new Set([currency, ...CURRENCIES])].map((c) => (
                  <NativeSelectOption key={c} value={c}>
                    {c}, {names.of(c)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label={t('mainAccount')} hint={t('mainAccountHint')}>
            {(id) => (
              <NativeSelect id={id} value={mainAccountId} onChange={(e) => setMainAccountId(e.target.value)}>
                <NativeSelectOption value="">{t('mainAccountNone')}</NativeSelectOption>
                {data.accounts
                  .filter((a) => !a.archived && a.spendable)
                  .map((a) => (
                    <NativeSelectOption key={a.id} value={a.id}>
                      {a.name}
                    </NativeSelectOption>
                  ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label={t('cushion')} hint={t('cushionHint')}>
            {(id) => <AmountInput id={id} value={cushion} onChange={setCushion} currency={currency} />}
          </FormField>
          <FormField label={t('emergencyMonths')} hint={t('emergencyHint')}>
            {(id) => (
              <NativeSelect id={id} value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                {[0, 3, 4, 6, 9, 12].map((n) => (
                  <NativeSelectOption key={n} value={n}>
                    {n === 0 ? t('noEmergencyTarget') : t('months', { count: n })}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>

        <fieldset>
          <legend className="font-semibold">{t('targetMix')}</legend>
          <p className="mb-3 text-sm text-muted-foreground">{t('targetMixHint')}</p>
          <div className="grid grid-cols-5 gap-2">
            {ASSET_CLASSES.map((c) => (
              <label key={c} className="flex flex-col gap-1 text-sm font-semibold">
                {tcl(c)}
                <span className="relative">
                  <Input
                    inputMode="numeric"
                    value={targets[c]}
                    onChange={(e) => setTargets({ ...targets, [c]: e.target.value.replace(/\D/g, '').slice(0, 3) })}
                    className="pr-6 tabular-nums"
                  />
                  <span aria-hidden className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground">
                    %
                  </span>
                </span>
              </label>
            ))}
          </div>
          {filled.length > 0 ? (
            <p className={cn('mt-2 text-sm font-semibold', sum === 100 ? 'text-done' : 'text-late-ink')} aria-live="polite">
              {t('targetSum', { sum })}
            </p>
          ) : null}
        </fieldset>

        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <BusyButton type="submit" busy={save.isPending} className="self-end">
          {t('saveSettings')}
        </BusyButton>
      </form>
    </section>
  );
}

function targetText(targets: Targets): Record<AssetClass, string> {
  return Object.fromEntries(ASSET_CLASSES.map((c) => [c, targets[c] === null ? '' : String(targets[c])])) as Record<AssetClass, string>;
}
