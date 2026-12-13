#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { createServer, request: httpRequest } = require('node:http');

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
  headers.host = `127.0.0.1:${spec.forwardPort}`;
  headers['x-docket-gateway-key'] = spec.key;
  const forwarded = httpRequest(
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
  forwarded.on('error', () => {
    if (!outgoing.headersSent) outgoing.writeHead(502);
    outgoing.destroy();
  });
  incoming.on('aborted', () => forwarded.destroy());
  outgoing.on('close', () => forwarded.destroy());
  incoming.pipe(forwarded);
});
server.listen(spec.listenPort || 0, '127.0.0.1', () => {
  process.stdout.write(JSON.stringify({ port: server.address().port }) + '\n');
});
process.stdin.on('end', () => {
  server.closeAllConnections();
  server.close();
});
process.stdin.resume();
