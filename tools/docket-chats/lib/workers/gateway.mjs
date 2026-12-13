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
  const keys = new Map();
  let server;
  let listening;
  const handle = (incoming, outgoing) => {
    const supplied = incoming.headers[keyHeader];
    const authorized = [...keys.values()].some((key) => keyMatches(supplied, key));
    if (!authorized || !allowed(incoming)) {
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
  return {
    async open({ dispatchId }) {
      if (!/^dp_[A-Za-z0-9_]+$/.test(dispatchId) || keys.has(dispatchId))
        throw new Error('Invalid or duplicate worker dispatch');
      if (!server) {
        server = createServer(handle);
        server.listen(0, '127.0.0.1');
        listening = once(server, 'listening');
      }
      await listening;
      const key = randomBytes(32).toString('base64url');
      keys.set(dispatchId, key);
      return {
        address: { host: '127.0.0.1', port: server.address().port },
        key,
        async close() {
          keys.delete(dispatchId);
        },
      };
    },
    async close() {
      keys.clear();
      if (server) {
        await new Promise((resolve) => server.close(resolve));
        server = null;
        listening = null;
      }
    },
  };
}
