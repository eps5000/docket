'use strict';
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

function reachable(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function receive() {
  const input = readline.createInterface({ input: process.stdin });
  const lines = input[Symbol.asyncIterator]();
  const { worker, port, key } = JSON.parse((await lines.next()).value);
  if (
    !worker ||
    !/^[\w-]{1,96}$/.test(worker) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !/^[\w-]{43}$/.test(key)
  )
    throw Error('Invalid worker channel');
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && !a.internal);
  if (
    !addresses.length ||
    (await Promise.all(addresses.map((a) => reachable(a.address, port)))).some(Boolean)
  )
    throw Error('SSH public reverse bind refused');
  if (!(await reachable('127.0.0.1', port))) throw Error('No loopback forward');
  const dir = path.join(os.homedir(), '.docket', 'manual', worker);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'channel.json');
  fs.writeFileSync(file, JSON.stringify({ port, key }), { flag: 'wx', mode: 0o600 });
  try {
    console.log('Ready for DOCKET_WORKER_ID=' + worker + ' on loopback port ' + port);
    await lines.next();
  } finally {
    fs.unlinkSync(file);
  }
}
receive().catch(() => {
  console.error('Worker channel refused or already active');
  process.exit(1);
});
