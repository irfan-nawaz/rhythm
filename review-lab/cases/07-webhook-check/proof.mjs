import { createServer } from 'node:http';
export default async function (t) {
  let inside = 0;
  const listen = (handler) => new Promise((resolve) => { const s = createServer(handler).listen(0, '127.0.0.1', () => resolve([s, `http://127.0.0.1:${s.address().port}/`])); });
  const [a, secret] = await listen((_req, res) => { inside += 1; res.end(); });
  const [b, front] = await listen((_req, res) => { res.writeHead(302, { location: secret }).end(); });
  await t.migrate();
  const api = await t.start('api', { WEBHOOK_ALLOW_PRIVATE: 'true' });
  const asha = await t.person(api);
  t.expect((await asha.post('/api/webhooks', { url: front })).status, 201, 'an address that answers is saved');
  a.close(); b.close();
  t.assert.equal(inside, 0, 'it followed the redirect to an address nobody checked');
}
