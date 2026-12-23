export default async function (t) {
  await t.migrate();
  const api = await t.start('api');
  const phone = await t.person(api);
  const login = await t.request(api, 'POST', '/api/auth/login', { body: { email: phone.email, password: phone.password } });
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  t.expect((await t.request(api, 'GET', '/api/me', { cookie })).status, 200, 'the other device is signed in');
  t.expect((await phone.post('/api/me/password', { current: phone.password, next: 'battery staple' })).status, 204, 'the password changes');
  t.expect((await phone.get('/api/me')).status, 200, 'this device stays signed in');
  t.assert.equal((await t.request(api, 'GET', '/api/me', { cookie })).status, 401, 'the other device is still signed in');
}
