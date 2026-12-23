import { z } from 'zod';

export const uuid = z.uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

/** A YYYY-MM-DD that exists: not 2026-02-31, which Date.parse quietly rolls into March. */
export const realDate = isoDate.refine((d) => {
  const t = Date.parse(d);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d);
}, 'Not a real date');

/** Turn a search string into a safe ILIKE pattern. */
export function likePattern(text: string, mode: 'contains' | 'prefix' = 'contains'): string {
  const escaped = text.replace(/[\\%_]/g, (c) => `\\${c}`);
  return mode === 'prefix' ? `${escaped}%` : `%${escaped}%`;
}
