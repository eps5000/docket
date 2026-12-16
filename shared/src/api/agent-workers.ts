/** DKT-443 host-only worker dispatch wire surface; it adds no MCP tool. */
export const HOST_DISPATCH_ROUTES = [
  { method: 'GET', path: '/agent/dispatches/wait' },
  { method: 'POST', path: '/agent/dispatches/:id/claim' },
  { method: 'POST', path: '/agent/dispatches/:id/state' },
  { method: 'POST', path: '/agent/dispatches/:id/output' },
  { method: 'POST', path: '/agent/dispatches/:id/session' },
  { method: 'POST', path: '/agent/dispatches/:id/end' },
  // DKT-447: an agent's usage limit, under the reporting dispatch's lease.
  { method: 'POST', path: '/agent/dispatches/:id/limit' },
  { method: 'POST', path: '/agent/workers/heartbeat' },
  { method: 'GET', path: '/agent/dispatches/:id/messages' },
  { method: 'GET', path: '/agent/dispatches/:id/brief' },
  { method: 'POST', path: '/agent/boxes/events' },
] as const;
