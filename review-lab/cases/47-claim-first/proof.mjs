import { createServer } from 'node:http';
export default async function (t) {
  await t.migrate();
  let calls = 0;
  const server = await new Promise((resolve) => { const s = createServer((_req, res) => { calls += 1; res.writeHead(calls === 1 ? 503 : 200).end(); }).listen(0, '127.0.0.1', () => resolve(s)); });
  const [asha] = await t.sql`insert into users (email, password_hash, name) values ('asha@example.com', 'x', 'Asha') returning id`;
  await t.sql`insert into webhooks (user_id, url, secret) values (${asha.id}, ${`http://127.0.0.1:${server.address().port}/`}, 'whsec_x')`;
  const [n] = await t.sql`insert into notifications (user_id, kind, occurrence_key, title, body) values (${asha.id}, 'test', 'one', 'Hello', '') returning id`;
  const { DeliveryService } = await t.load('worker/delivery.service.js');
  const { sql } = await t.load('db.js');
  const worker = new DeliveryService(sql);
  t.expect(await worker.deliver(n.id).then(() => 'sent', () => 'failed'), 'failed', 'the first try');
  const second = await worker.deliver(n.id);
  server.close();
  t.assert.equal(second, 'sent', 'the retry');
}
