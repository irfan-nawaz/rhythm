export default async function (t) {
  const { upcomingDates } = await t.load('domain/schedule.js');
  const rent = (dayOfMonth) => ({ scheduleType: 'monthly', dayOfMonth, daysOfWeek: null, dueTime: '09:00', timesPerWeek: null, graceMinutes: 0 });
  t.expect(upcomingDates(rent(5), '2026-01-15', 3), ['2026-02-05', '2026-03-05', '2026-04-05'], 'an ordinary day');
  t.assert.deepEqual(upcomingDates(rent(31), '2026-01-15', 4), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'], 'the 31st');
}
