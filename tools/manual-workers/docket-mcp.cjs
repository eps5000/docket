'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const create = require('./docket-mcp-bridge.cjs');

function channel() {
  const worker = process.env.DOCKET_WORKER_ID;
  if (!worker || !/^[a-zA-Z0-9_-]{1,96}$/.test(worker)) throw Error('Set DOCKET_WORKER_ID');
  const dir = path.join(os.homedir(), '.docket', 'manual', worker);
  const { port, key } = JSON.parse(fs.readFileSync(path.join(dir, 'channel.json'), 'utf8'));
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[\w-]{43}$/.test(key))
    throw Error('Invalid worker channel');
  return { dir, port, key };
}

module.exports = function (options = {}) {
  const { dir, port, key } = channel();
  return create({
    ...options,
    clientName: options.clientName || process.env.DOCKET_CLIENT || 'codex',
    store: path.join(dir, 'runs'),
    url: 'http://127.0.0.1:' + port,
    gatewayKey: key,
    token: false,
  });
};

module.exports.channel = channel;
