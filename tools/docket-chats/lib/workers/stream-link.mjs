import { request } from 'node:http';
import { performServerHandshake, constants } from 'node:http2';
import { Duplex } from 'node:stream';

const hop = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
function headersOf(headers) {
  return Object.fromEntries(
    Object.entries(headers).filter(([key]) => !key.startsWith(':') && !hop.has(key)),
  );
}

// The target is fixed by the runner. The gateway verifies the supplied key and route.
function relay(stream, headers, port) {
  stream.on('error', () => stream.destroy());
  const fail = () => stream.close(constants.NGHTTP2_INTERNAL_ERROR);
  try {
    const upstream = request(
      {
        host: '127.0.0.1',
        port,
        path: headers[':path'],
        method: headers[':method'],
        headers: headersOf(headers),
        agent: false,
      },
      (response) => {
        response.on('error', fail);
        if (stream.destroyed) {
          response.destroy();
          return;
        }
        stream.respond({ ':status': response.statusCode, ...headersOf(response.headers) });
        response.pipe(stream);
      },
    );
    upstream.on('error', fail);
    stream.on('close', () => upstream.destroy());
    stream.pipe(upstream);
  } catch {
    fail();
  }
}

export function readProxy(tunnel, gatewayPort) {
  return new Promise((resolve, reject) => {
    tunnel.once('error', reject);
    tunnel.once('exit', () => reject(new Error('SSH gateway tunnel exited')));
    let prefix = Buffer.alloc(0);
    function read(chunk) {
      const end = chunk.indexOf(10);
      prefix = Buffer.concat([prefix, end < 0 ? chunk : chunk.subarray(0, end)]);
      if (end < 0 && prefix.length <= 256) return;
      tunnel.stdout.off('data', read);
      tunnel.stdout.pause();
      try {
        if (prefix.length > 256) throw new Error();
        const ready = JSON.parse(prefix.toString());
        if (gatewayPort) {
          // SSH can batch the JSON line and the start of the HTTP/2 preface.
          tunnel.stdout.unshift(chunk.subarray(end + 1));
          const socket = Duplex.from({ readable: tunnel.stdout, writable: tunnel.stdin });
          // SSH EOF ends both directions. Tear down the duplex before HTTP/2 sees a
          // half-close and tries to write a final frame during pipe shutdown.
          tunnel.stdout.once('end', () => socket.destroy());
          tunnel.once('exit', () => socket.destroy());
          const session = performServerHandshake(socket, { maxHeaderListPairs: 128 });
          session.on('error', () => tunnel.kill());
          session.on('stream', (stream, headers) => relay(stream, headers, gatewayPort));
        }
        resolve(ready);
      } catch {
        reject(new Error('Remote gateway readiness invalid'));
      }
    }
    tunnel.stdout.on('data', read);
  });
}

// One window per outage. A slow reach or handshake gets only its own 20-second slot.
export function watchStream({ tunnel, signal, reach, connect, lost }) {
  let timer, attempt;
  let closed = false;
  function stop() {
    closed = true;
    clearTimeout(timer);
    attempt?.abort();
    signal?.removeEventListener('abort', stop);
    tunnel.off('exit', dropped);
    if (signal?.aborted) tunnel.kill('SIGKILL');
  }
  function dropped() {
    retry(0);
  }
  function watch() {
    if (tunnel.exitCode !== null || tunnel.signalCode !== null) dropped();
    else tunnel.once('exit', dropped);
  }
  function retry(index) {
    attempt?.abort();
    if (index === 3) {
      stop();
      lost();
      return;
    }
    attempt = new AbortController();
    timer = setTimeout(() => retry(index + 1), 20_000);
    void restart(attempt.signal);
  }
  async function restart(slot) {
    let child;
    try {
      if (reach && (await reach(slot)).result !== 'done') return;
      if (slot.aborted) return;
      child = await connect(slot);
    } catch {
      // The next slot is already scheduled. Never relay provider errors or SSH output.
      return;
    }
    if (closed || slot.aborted) return void child.kill();
    clearTimeout(timer);
    attempt = undefined;
    tunnel = child;
    watch();
  }
  if (signal?.aborted) stop();
  else {
    signal?.addEventListener('abort', stop, { once: true });
    watch();
  }
  return stop;
}
