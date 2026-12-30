'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { BusyButton, ErrorNote, FormField, Loading, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { UNITS, api, errorMessage, type Recipe, type Unit } from '@/lib/api';

interface Row {
  key: number;
  name: string;
  quantity: string;
  unit: Unit;
}

const FRACTIONS: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };

/** "1.5", "1,5", "1 1/2", "1½" and "½" all mean one and a half. Empty is "to taste". */
export function parseQuantity(text: string): number | null | 'invalid' {
  const s = text.trim().replace(',', '.');
  if (!s) return null;
  const glyph = /^(\d+)?\s*([¼½¾⅓⅔])$/.exec(s);
  if (glyph) return Number(glyph[1] ?? 0) + FRACTIONS[glyph[2]!]!;
  const fraction = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(s);
  if (fraction) {
    const value = Number(fraction[1] ?? 0) + Number(fraction[2]) / Number(fraction[3]);
    return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : 'invalid';
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : 'invalid';
}

const optional = (text: string) => (text.trim() === '' ? null : Number(text.replace(',', '.')));

/**
 * Add or change a recipe: what it makes, what goes in, and (optionally) its
 * calories per serving, which lets a planned meal be logged in one tap.
 */
export function RecipeSheet({
  open,
  onOpenChange,
  groupId,
  recipeId,
  ingredientNames,
  upcoming,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupId: string;
  /** Null for a new recipe. */
  recipeId: string | null;
  ingredientNames: string[];
  /** Meals it's planned for from today on; they go if it's deleted. */
  upcoming: number;
}) {
  const t = useTranslations('kitchen.recipeSheet');
  const tu = useTranslations('kitchen.unitNames');
  const queryClient = useQueryClient();
  const listId = useId();
  const nextKey = useRef(0);
  const recipe = useQuery({
    queryKey: ['kitchen', 'recipe', recipeId],
    queryFn: () => api.get<{ recipe: Recipe }>(`/api/recipes/${recipeId}`),
    enabled: open && recipeId !== null,
  });
  const [title, setTitle] = useState('');
  const [emoji, setEmoji] = useState('');
  const [servings, setServings] = useState('4');
  const [minutes, setMinutes] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [steps, setSteps] = useState('');
  const [kcal, setKcal] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const loaded = recipeId === null ? null : recipe.data?.recipe;

  const row = (r?: Partial<Row>): Row => ({ key: nextKey.current++, name: '', quantity: '', unit: 'g', ...r });

  useEffect(() => {
    if (!open) return;
    if (recipeId !== null && !loaded) return;
    const fmt = (n: number | null | undefined) => (n == null ? '' : String(n));
    setTitle(loaded?.title ?? '');
    setEmoji(loaded?.emoji ?? '');
    setServings(String(loaded?.servings ?? 4));
    setMinutes(fmt(loaded?.prepMinutes));
    setRows(loaded?.ingredients.length ? loaded.ingredients.map((i) => row({ name: i.name, quantity: fmt(i.quantity), unit: i.unit ?? 'pcs' })) : [row(), row(), row()]);
    setSteps(loaded?.steps ?? '');
    setKcal(fmt(loaded?.kcal));
    setProtein(fmt(loaded?.proteinG));
    setCarbs(fmt(loaded?.carbsG));
    setFat(fmt(loaded?.fatG));
    setError(null);
    setConfirming(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, recipeId, loaded]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['kitchen'] });
  const save = useMutation({
    mutationFn: (body: unknown) => (recipeId ? api.patch(`/api/recipes/${recipeId}`, body) : api.post(`/api/groups/${groupId}/recipes`, body)),
    onSuccess: () => {
      toast.success(recipeId ? t('saved') : t('added', { title: title.trim() }));
      void refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/recipes/${recipeId}`),
    onSuccess: () => {
      toast.success(t('deleted'));
      void refresh();
      onOpenChange(false);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const update = (key: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  function submit(event: FormEvent) {
    event.preventDefault();
    const people = Number(servings);
    if (!Number.isInteger(people) || people < 1 || people > 50) return setError(t('servingsInvalid'));
    const ingredients = [];
    for (const r of rows) {
      if (!r.name.trim()) continue;
      const quantity = parseQuantity(r.quantity);
      if (quantity === 'invalid') return setError(t('quantityInvalid', { name: r.name.trim() }));
      ingredients.push({ name: r.name.trim(), quantity, unit: quantity === null ? null : r.unit });
    }
    const numbers = { prepMinutes: optional(minutes), kcal: optional(kcal), proteinG: optional(protein), carbsG: optional(carbs), fatG: optional(fat) };
    if (Object.values(numbers).some((n) => n !== null && (!Number.isFinite(n) || n < 0))) return setError(t('numberInvalid'));
    setError(null);
    save.mutate({ title: title.trim(), emoji: emoji.trim() || null, servings: people, steps: steps.trim() || null, ingredients, ...numbers, prepMinutes: numbers.prepMinutes === null ? null : Math.round(numbers.prepMinutes) });
  }

  const nutritionSet = [kcal, protein, carbs, fat].some((v) => v.trim() !== '');

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={recipeId ? t('editTitle') : t('addTitle')}>
      {recipeId !== null && recipe.isPending ? (
        <Loading />
      ) : recipe.isError ? (
        <ErrorNote message={errorMessage(recipe.error)} onRetry={() => recipe.refetch()} />
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-5">
          <div className="grid grid-cols-[4.5rem_1fr] gap-3">
            <FormField label={t('emoji')}>{(id) => <Input id={id} value={emoji} maxLength={16} onChange={(e) => setEmoji(e.target.value)} placeholder="🍲" className="text-center text-xl" />}</FormField>
            <FormField label={t('name')}>{(id) => <Input id={id} value={title} maxLength={80} required onChange={(e) => setTitle(e.target.value)} placeholder={t('namePlaceholder')} />}</FormField>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FormField label={t('servings')}>{(id) => <Input id={id} inputMode="numeric" value={servings} onChange={(e) => setServings(e.target.value)} required />}</FormField>
            <FormField label={t('minutes')}>{(id) => <Input id={id} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="30" />}</FormField>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="font-semibold">{t('ingredients')}</legend>
            <p className="text-sm text-muted-foreground">{t('ingredientsHint')}</p>
            <datalist id={listId}>
              {ingredientNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <ul className="flex flex-col gap-3">
              {rows.map((r, index) => (
                <li key={r.key} className="grid grid-cols-[1fr_1fr_auto] gap-2 sm:grid-cols-[1fr_5.5rem_6rem_auto]">
                  <Input
                    className="col-span-3 sm:col-span-1"
                    aria-label={t('ingredientName', { n: index + 1 })}
                    list={listId}
                    value={r.name}
                    maxLength={80}
                    onChange={(e) => update(r.key, { name: e.target.value })}
                    placeholder={index === 0 ? t('ingredientPlaceholder') : undefined}
                  />
                  <Input aria-label={t('quantity', { n: index + 1 })} inputMode="decimal" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} placeholder={t('toTaste')} />
                  <NativeSelect aria-label={t('unit', { n: index + 1 })} value={r.unit} onChange={(e) => update(r.key, { unit: e.target.value as Unit })}>
                    {UNITS.map((u) => (
                      <NativeSelectOption key={u} value={u}>
                        {tu(u)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button type="button" variant="ghost" size="icon" aria-label={t('removeIngredient', { n: index + 1 })} onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
            <Button type="button" variant="outline" className="self-start" onClick={() => setRows((list) => [...list, row()])}>
              <Plus aria-hidden />
              {t('addIngredient')}
            </Button>
          </fieldset>

          <FormField label={t('steps')}>{(id) => <Textarea id={id} value={steps} maxLength={4000} rows={4} onChange={(e) => setSteps(e.target.value)} placeholder={t('stepsPlaceholder')} />}</FormField>

          <details open={nutritionSet} className="rounded-2xl bg-muted p-4">
            <summary className="cursor-pointer font-semibold">{t('nutrition')}</summary>
            <p className="mt-1 text-sm text-muted-foreground">{t('nutritionHint')}</p>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <FormField label={t('kcal')}>{(id) => <Input id={id} inputMode="decimal" value={kcal} onChange={(e) => setKcal(e.target.value)} className="bg-background" />}</FormField>
              <FormField label={t('protein')}>{(id) => <Input id={id} inputMode="decimal" value={protein} onChange={(e) => setProtein(e.target.value)} className="bg-background" />}</FormField>
              <FormField label={t('carbs')}>{(id) => <Input id={id} inputMode="decimal" value={carbs} onChange={(e) => setCarbs(e.target.value)} className="bg-background" />}</FormField>
              <FormField label={t('fat')}>{(id) => <Input id={id} inputMode="decimal" value={fat} onChange={(e) => setFat(e.target.value)} className="bg-background" />}</FormField>
            </div>
          </details>

          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
          {confirming ? (
            <p role="alert" className="rounded-xl bg-late-soft px-3 py-2 text-late-ink">
              {upcoming > 0 ? t('deleteConfirmPlanned', { count: upcoming }) : t('deleteConfirm')}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            {recipeId ? (
              <BusyButton type="button" variant="ghost" className="text-destructive" onClick={() => (confirming ? remove.mutate() : setConfirming(true))} busy={remove.isPending}>
                {confirming ? t('deleteYes') : t('delete')}
              </BusyButton>
            ) : (
              <span />
            )}
            <BusyButton type="submit" busy={save.isPending}>
              {recipeId ? t('save') : t('add')}
            </BusyButton>
          </div>
        </form>
      )}
    </Sheet>
  );
}
