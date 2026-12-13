import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';

const keyHeader = 'x-docket-gateway-key';
const hopHeaders = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function allowed(request) {
  if (
    typeof request.url !== 'string' ||
    !request.url.startsWith('/') ||
    request.url.startsWith('//') ||
    request.url.includes('#')
  )
    return false;
  let url;
  try {
    url = new URL(request.url, 'http://127.0.0.1');
  } catch {
    return false;
  }
  if (url.pathname === '/mcp')
    return !url.search && ['GET', 'POST', 'DELETE'].includes(request.method);
  return url.pathname === '/agent/changes/wait' && request.method === 'GET';
}

function keyMatches(provided, expected) {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A single loopback listener serves dispatches; closing a dispatch revokes only its key. */
export function createGateway({ baseUrl }) {
  const upstream = new URL(baseUrl);
  if (
    upstream.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(upstream.hostname) ||
    upstream.username ||
    upstream.password ||
    upstream.pathname !== '/' ||
    upstream.search ||
    upstream.hash
  )
    throw new Error('Worker gateway needs a loopback Docket URL');
  const dispatches = new Map();
  const handle = (entry, incoming, outgoing) => {
    const supplied = incoming.headers[keyHeader];
    if (entry.closed || !keyMatches(supplied, entry.key) || !allowed(incoming)) {
      outgoing.writeHead(403).end();
      return;
    }
    const headers = Object.fromEntries(
      Object.entries(incoming.headers).filter(
        ([name]) => name !== keyHeader && name !== 'host' && !hopHeaders.has(name),
      ),
    );
    headers.host = upstream.host;
    const forwarded = httpRequest(
      {
        hostname: upstream.hostname.replace(/^\[|\]$/g, ''),
        port: upstream.port || 80,
        path: incoming.url,
        method: incoming.method,
        headers,
      },
      (response) => {
        const responseHeaders = Object.fromEntries(
          Object.entries(response.headers).filter(([name]) => !hopHeaders.has(name)),
        );
        outgoing.writeHead(response.statusCode, responseHeaders);
        response.pipe(outgoing);
      },
    );
    forwarded.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.on('aborted', () => forwarded.destroy());
    outgoing.on('close', () => forwarded.destroy());
    incoming.pipe(forwarded);
  };
  const stop = async (entry) => {
    if (entry.closed) return;
    entry.closed = true;
    dispatches.delete(entry.dispatchId);
    entry.server.closeAllConnections();
    await new Promise((resolve) => entry.server.close(resolve));
  };
  return {
    async open({ dispatchId }) {
      if (!/^dp_[A-Za-z0-9_]+$/.test(dispatchId) || dispatches.has(dispatchId))
        throw new Error('Invalid or duplicate worker dispatch');
      const entry = {
        dispatchId,
        key: randomBytes(32).toString('base64url'),
        closed: false,
      };
      entry.server = createServer((incoming, outgoing) => handle(entry, incoming, outgoing));
      dispatches.set(dispatchId, entry);
      entry.server.listen(0, '127.0.0.1');
      try {
        await once(entry.server, 'listening');
      } catch (error) {
        dispatches.delete(dispatchId);
        throw error;
      }
      return {
        address: { host: '127.0.0.1', port: entry.server.address().port },
        key: entry.key,
        close: () => stop(entry),
      };
    },
    async close() {
      await Promise.all([...dispatches.values()].map(stop));
    },
  };
}
