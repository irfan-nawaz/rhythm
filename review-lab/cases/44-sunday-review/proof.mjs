export default async function (t) {
  const { reviewWeek } = await t.load('domain/review.js');
  t.expect(reviewWeek('2026-12-23'), { start: '2026-12-21', end: '2026-12-27' }, 'a Wednesday');
  t.assert.deepEqual(reviewWeek('2026-12-27'), { start: '2026-12-21', end: '2026-12-27' }, 'a Sunday');
}
