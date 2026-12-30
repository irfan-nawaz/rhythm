// A reminder's occurrence key says which time it's about, so the same reminder
// is never written twice (a unique index covers user, task, kind and key).
// Task reminders start with the local date: '2026-11-19', or
// '2026-11-19@2026-11-19T03:45' for a snooze. "Twice a week" quotas use the
// week ('2026-W47'), and money warnings have keys of their own
// ('short:2026-11-20', 'budget:food:2026-11').

/** The local date a task reminder is about, or null when it's about a week. */
export function occurrenceDate(occurrenceKey: string): string | null {
  return /^\d{4}-\d{2}-\d{2}/.exec(occurrenceKey)?.[0] ?? null;
}
