import { parseDateParam } from '@/lib/time';
import { GroceriesView } from './groceries-view';

/** /food/groceries?week=2026-11-23: any day of the week to shop for. */
export default async function GroceriesPage({ searchParams }: { searchParams: Promise<{ week?: string | string[] }> }) {
  const { week } = await searchParams;
  return <GroceriesView initialWeek={parseDateParam(week)} />;
}
