import { parseDateParam } from '@/lib/time';
import { PlanView } from './plan-view';

/** /food/plan?week=2026-11-23: any day of the week to open. */
export default async function PlanPage({ searchParams }: { searchParams: Promise<{ week?: string | string[] }> }) {
  const { week } = await searchParams;
  return <PlanView initialWeek={parseDateParam(week)} />;
}
