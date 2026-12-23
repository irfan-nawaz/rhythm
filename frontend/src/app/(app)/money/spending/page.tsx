import { SpendingView } from './spending-view';

/** /money/spending?month=2026-11&entry=<id>: the entry opens for editing (the "Change" link after paying a bill). */
export default async function SpendingPage({ searchParams }: { searchParams: Promise<{ month?: string | string[]; entry?: string | string[] }> }) {
  const { month, entry } = await searchParams;
  const m = typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : null;
  const e = typeof entry === 'string' && /^[0-9a-f-]{36}$/i.test(entry) ? entry : null;
  return <SpendingView initialMonth={m} entryId={e} />;
}
