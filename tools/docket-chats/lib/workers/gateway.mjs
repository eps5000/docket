import { createServer } from 'node:http';
import { once } from 'node:events';

// Deliberately permissive RED baseline. The gateway policy test must reject it.
export function createGateway({ baseUrl }) {
  return {
    async open() {
      const server = createServer(async (request, response) => {
        const upstream = await fetch(baseUrl + request.url, { method: request.method });
        response.writeHead(upstream.status, Object.fromEntries(upstream.headers));
        response.end(await upstream.text());
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      return {
        address: { host: '127.0.0.1', port: server.address().port },
        key: 'red-baseline',
        close: () => new Promise((resolve) => server.close(resolve)),
      };
    },
  };
}
