export default async function (t) {
  const { LiveService } = await t.load('api/live/live.js');
  const live = new LiveService(null);
  const seen = [];
  let ended = false;
  live.open('u1', 200).subscribe({ next: (e) => seen.push(e.type), complete: () => (ended = true) });
  t.assert.equal(live.streams.size, 1);
  await t.sleep(400);
  t.assert.deepEqual([seen, ended, live.streams.size], [['ready'], true, 0]);
}
