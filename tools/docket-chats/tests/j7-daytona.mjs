import { fakeDaytona } from './fake-daytona.mjs';
export async function sharedDaytona(t) {
  const api = await fakeDaytona(t);
  api.key = 'j7-fake-daytona-key';
  const snapshots = new Map(),
    sandboxes = new Map(),
    live = new Set();
  const privateName = 'docket-GF-aaaaaaaaaaaa';
  snapshots.set(privateName, {
    id: 'private',
    name: privateName,
    state: 'active',
    createdAt: new Date(0).toISOString(),
  });
  sandboxes.set('other', { name: 'other' });
  const builds = [],
    creates = [];
  let tokens = 0;
  api.reply = ({ path, method, body, authorized }, res) => {
    if (!authorized) {
      res.statusCode = 401;
      return { message: 'Unknown test key' };
    }
    if (path === '/snapshots' && method === 'POST') {
      builds.push(body);
      if (api.key === 'j7-sandbox-only-key') {
        res.statusCode = 403;
        return { message: 'Access denied' };
      }
      const item = {
        name: body.name,
        id: 'build-' + builds.length,
        createdAt: new Date(builds.length * 1000).toISOString(),
        state: 'active',
      };
      snapshots.set(item.name, item);
      return item;
    }
    if (path === '/snapshots' && method === 'GET')
      return { items: [...snapshots.values()], page: 1, totalPages: 1 };
    const [, resource, name, action] = path.split('/');
    if (resource === 'snapshots') {
      if (method === 'DELETE') {
        const match = [...snapshots.values()].find((s) => s.id === name);
        return match && snapshots.delete(match.name);
      }
      if (!snapshots.has(name)) res.statusCode = 404;
      return snapshots.get(name) ?? {};
    }
    if (resource === 'sandbox' && action === 'ssh-access' && sandboxes.has(name)) {
      if (method === 'DELETE') {
        live.delete(name);
        return {};
      }
      live.add(name);
      return { token: 'sc766tokenfixture' + ++tokens };
    }
    if (path === '/sandbox' && method === 'GET')
      return { items: [...sandboxes.values()], nextCursor: null };
    if (path === '/sandbox' && method === 'POST') {
      if (body.snapshot && snapshots.get(body.snapshot)?.state !== 'active') {
        res.statusCode = 400;
        return { message: 'Snapshot unavailable' };
      }
      creates.push(body);
      sandboxes.set(body.name, body);
    } else if (resource === 'sandbox' && method === 'DELETE' && !action) sandboxes.delete(name);
    else {
      res.statusCode = 400;
      return { message: 'Unexpected request' };
    }
    return { state: 'started' };
  };
  return { api, snapshots, sandboxes, privateName, live, creates, builds };
}
