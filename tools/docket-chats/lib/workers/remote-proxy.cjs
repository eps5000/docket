#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { createServer, request: httpRequest } = require('node:http');

let session;
const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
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
const server = createServer((incoming, outgoing) => {
  const prefix = '/' + spec.proxyKey;
  if (typeof incoming.url !== 'string' || !incoming.url.startsWith(prefix + '/')) {
    outgoing.writeHead(403, { connection: 'close' });
    outgoing.end(() => incoming.socket.destroy());
    return;
  }
  const path = incoming.url.slice(prefix.length);
  const headers = Object.fromEntries(
    Object.entries(incoming.headers).filter(([name]) => name !== 'host' && !hopHeaders.has(name)),
  );
  if (!session) headers.host = `127.0.0.1:${spec.forwardPort}`;
  headers['x-docket-gateway-key'] = spec.key;
  let forwarded;
  try {
    forwarded = session
      ? session.request(
          {
            ...headers,
            ':method': incoming.method,
            ':path': path,
          },
          { endStream: false },
        )
      : httpRequest(
          { host: '127.0.0.1', port: spec.forwardPort, path, method: incoming.method, headers },
          (response) => {
            outgoing.writeHead(response.statusCode, response.headers);
            outgoing.flushHeaders();
            response.on('close', () => {
              if (!response.complete) outgoing.destroy();
            });
            response.pipe(outgoing);
          },
        );
  } catch {
    outgoing.writeHead(502);
    outgoing.end();
    return;
  }
  if (session) {
    forwarded.on('response', ({ ':status': status, ...responseHeaders }) => {
      outgoing.writeHead(status, responseHeaders);
      outgoing.flushHeaders();
      forwarded.pipe(outgoing);
    });
    forwarded.on('close', () => {
      if (!forwarded.readableEnded) outgoing.destroy();
    });
  }
  forwarded.on('error', () => {
    if (!outgoing.headersSent) outgoing.writeHead(502);
    outgoing.destroy();
  });
  incoming.on('aborted', () => forwarded.destroy());
  outgoing.on('close', () => forwarded.destroy());
  incoming.pipe(forwarded);
});
async function start() {
  const stdio = spec.upstream === 'stdio';
  // Match remote-agent.cjs launchFile. A late reconnect must not undo finish or watchdog expiry.
  const launch = process.env.DOCKET_LAUNCH_ID;
  if (stdio && launch) {
    const { dirname, join } = require('node:path');
    const id = require('node:crypto')
      .createHash('sha256')
      .update(launch)
      .digest('hex')
      .slice(0, 32);
    if (fs.existsSync(join(dirname(process.argv[2]), 'launches', id + '.closed.json')))
      process.exit(3);
  }
  const http2 = stdio && (await import('node:http2'));
  const streams = stdio && (await import('node:stream'));
  // The SSH bootstrap consumes argv[2] for the config file. Reconnects supply the original port.
  const port = stdio && process.argv[3] ? Number(process.argv[3]) : spec.listenPort;
  server.listen(port || 0, '127.0.0.1', () => {
    // The readiness line precedes the binary HTTP/2 preface, even on a reused port.
    process.stdout.write(JSON.stringify({ port: server.address().port }) + '\n');
    if (stdio) {
      session = http2.connect('http://127.0.0.1', {
        createConnection: () =>
          streams.Duplex.from({ readable: process.stdin, writable: process.stdout }),
      });
      session.on('error', shutdown);
      session.on('close', shutdown);
    }
  });
}
start();
function shutdown() {
  session?.destroy();
  server.closeAllConnections();
  server.close();
}
process.stdin.on('end', shutdown);
if (spec.upstream !== 'stdio') process.stdin.resume();
