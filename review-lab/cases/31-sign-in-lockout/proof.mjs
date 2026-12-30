export default async function (t) {
  await t.migrate();
  const [one, two] = [await t.start('api'), await t.start('api')];
  const asha = await t.person(one);
  const signIn = (api, password) => t.request(api, 'POST', '/api/auth/login', { body: { email: asha.email, password } });
  for (let i = 0; i < 5; i += 1) await signIn(one, `guess ${i}`);
  t.expect((await signIn(one, 'guess 6')).status, 429, 'locked where the guesses came in');
  t.assert.equal((await signIn(two, 'guess 7')).status, 429, 'the other copy of the API lets the guessing go on');
}
