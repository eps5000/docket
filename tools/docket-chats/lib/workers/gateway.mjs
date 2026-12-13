import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';

const keyHeader = 'x-docket-gateway-key';
const maxBodyBytes = 1_048_576;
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
    return null;
  let url;
  try {
    url = new URL(request.url, 'http://127.0.0.1');
  } catch {
    return null;
  }
  if (url.pathname === '/mcp')
    return !url.search && ['GET', 'POST', 'DELETE'].includes(request.method) ? url.pathname : null;
  return url.pathname === '/agent/changes/wait' && request.method === 'GET'
    ? url.pathname + url.search
    : null;
}

function keyMatches(provided, expected) {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function refuse(socket, outgoing, status) {
  try {
    if (outgoing.destroyed) return socket?.destroy();
    if (!outgoing.headersSent) outgoing.writeHead(status, { connection: 'close' });
    outgoing.end(() => socket?.destroy());
  } catch {
    socket?.destroy();
  }
}

/** Each dispatch has its own loopback listener and key. */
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
  const handle = async (entry, incoming, outgoing, socket) => {
    const supplied = incoming.headers[keyHeader];
    const path = allowed(incoming);
    if (entry.closed || !keyMatches(supplied, entry.key) || !path) {
      refuse(socket, outgoing, 403);
      return;
    }
    if (
      incoming.method !== 'POST' &&
      (incoming.headers['transfer-encoding'] || Number(incoming.headers['content-length']) > 0)
    ) {
      refuse(socket, outgoing, 403);
      return;
    }
    if (incoming.method === 'POST' && Number(incoming.headers['content-length']) > maxBodyBytes) {
      refuse(socket, outgoing, 413);
      return;
    }
    let body;
    if (incoming.method === 'POST') {
      const chunks = [];
      let size = 0;
      const complete = await new Promise((resolve) => {
        const cleanup = () => {
          incoming.off('data', onData);
          incoming.off('end', onEnd);
          incoming.off('error', onError);
          incoming.off('aborted', onError);
        };
        const onData = (chunk) => {
          size += chunk.length;
          if (size > maxBodyBytes) {
            cleanup();
            incoming.pause();
            resolve(false);
          } else chunks.push(chunk);
        };
        const onEnd = () => {
          cleanup();
          resolve(true);
        };
        const onError = () => {
          cleanup();
          resolve(null);
        };
        incoming.on('data', onData);
        incoming.once('end', onEnd);
        incoming.once('error', onError);
        incoming.once('aborted', onError);
      });
      if (complete !== true) {
        refuse(socket, outgoing, complete === false ? 413 : 400);
        return;
      }
      body = Buffer.concat(chunks);
    }
    const headers = Object.fromEntries(
      Object.entries(incoming.headers).filter(
        ([name]) =>
          name !== keyHeader &&
          name !== 'host' &&
          name !== 'content-length' &&
          name !== 'expect' &&
          !hopHeaders.has(name),
      ),
    );
    headers.host = upstream.host;
    if (body) headers['content-length'] = String(body.length);
    const forwarded = httpRequest(
      {
        hostname: upstream.hostname.replace(/^\[|\]$/g, ''),
        port: upstream.port || 80,
        path,
        method: incoming.method,
        headers,
        agent: false,
      },
      (response) => {
        try {
          if (!Number.isInteger(response.statusCode) || response.statusCode < 100)
            throw new Error('Invalid upstream status');
          const responseHeaders = Object.fromEntries(
            Object.entries(response.headers).filter(([name]) => !hopHeaders.has(name)),
          );
          responseHeaders.connection = 'close';
          outgoing.writeHead(response.statusCode, responseHeaders);
          outgoing.flushHeaders();
          response.on('close', () => {
            if (!response.complete) outgoing.destroy();
          });
          response.on('error', () => outgoing.destroy());
          response.pipe(outgoing);
        } catch {
          response.destroy();
          refuse(socket, outgoing, 502);
        }
      },
    );
    forwarded.on('error', () =>
      outgoing.headersSent ? outgoing.destroy() : refuse(socket, outgoing, 502),
    );
    incoming.on('aborted', () => forwarded.destroy());
    outgoing.on('close', () => forwarded.destroy());
    forwarded.end(body);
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
      entry.server = createServer((incoming, outgoing) => {
        const socket = incoming.socket;
        void handle(entry, incoming, outgoing, socket).catch(() => refuse(socket, outgoing, 502));
      });
      entry.server.maxConnections = 32;
      entry.server.maxRequestsPerSocket = 1;
      entry.server.headersTimeout = 10_000;
      entry.server.requestTimeout = 30_000;
      entry.server.keepAliveTimeout = 1_000;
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
