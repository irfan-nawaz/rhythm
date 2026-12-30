export default async function (t) {
  const { safeNext } = await t.web('src/lib/safe-next.ts');
  t.expect([safeNext('/today'), safeNext('%2Fjoin%2Fabc'), safeNext('//evil.example'), safeNext('https://evil.example')], ['/today', '/join/abc', undefined, undefined], 'the ordinary cases');
  t.assert.equal(safeNext('%2F%2Fevil.example%2Flogin'), undefined, 'another site, encoded');
}
