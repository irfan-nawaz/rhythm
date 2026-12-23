import { parseDateParam } from '@/lib/time';
import { WeightView } from './weight-view';

/** /fitness/weight?log=2026-12-22 opens the form for that day: the Log button of a "Weigh in" task on Today. */
export default async function WeightPage({ searchParams }: { searchParams: Promise<{ log?: string | string[] }> }) {
  return <WeightView log={parseDateParam((await searchParams).log)} />;
}
