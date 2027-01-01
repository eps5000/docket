import { createServer } from 'node:http';
import { once } from 'node:events';

export async function fakeDaytona(t) {
  const calls = [];
  const fake = {
    calls,
    reply: ({ method, cursor }) =>
      method === 'GET'
        ? { items: [{ name: cursor ? 'second' : 'first' }], nextCursor: cursor ? null : 'page +2' }
        : { state: 'started' },
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let raw = '';
    for await (const piece of req) raw += piece;
    const call = {
      method: req.method,
      path: url.pathname,
      cursor: url.searchParams.get('cursor'),
      body: raw && JSON.parse(raw),
      authorized: req.headers.authorization === `Bearer ${fake.key}`,
    };
    calls.push(call);
    const data = fake.reply(call, res);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  fake.url = 'http://127.0.0.1:' + server.address().port;
  return fake;
}
