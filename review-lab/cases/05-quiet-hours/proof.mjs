export default async function (t) {
  const { inQuietHours } = await t.load('domain/reminders.js');
  t.expect([inQuietHours('14:00', '13:00', '15:00'), inQuietHours('16:00', '13:00', '15:00'), inQuietHours('14:00', null, null)], [true, false, false], 'an afternoon nap');
  t.assert.deepEqual(['23:30', '02:00', '06:59', '07:00', '12:00'].map((x) => inQuietHours(x, '22:00', '07:00')), [true, true, true, false, false], '22:00 to 07:00');
}
