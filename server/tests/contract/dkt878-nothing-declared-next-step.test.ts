import { expect, it } from 'vitest';
import { startDomain } from '../us1-helpers.js';
import { newTicket, packetArgs, statusOf } from '../us3-helpers.js';

it.each([
  { scope: 'running epic', build: true, manual: false },
  { scope: 'running epic', build: false, manual: true },
  { scope: 'standalone', build: true, manual: true },
])('nothing_declared in $scope with build writes $build', ({ scope, build, manual }) => {
  const d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' } });
  try {
    const epic = scope === 'running epic' ? newTicket(d, { type: 'Epic' }).id : undefined;
    const { id, agent } = newTicket(d, { epic });
    if (epic) expect(statusOf(d, epic).status).toBe('progress');
    expect(statusOf(d, id).status).toBe('progress');
    // Change ownership only after the same claimed, in-progress fixture is ready.
    if (build) d.server.runtime.config.engineWrites = ['build'];
    const err = d.fails(agent, (w, s) => s.packets.submit(w, packetArgs(id)), 'validation');
    expect(err.details).toMatchObject({ reason: 'nothing_declared' });
    const close = 'set_status "done"';
    if (manual) {
      expect(err.message).toContain(close);
      expect(err.message).not.toContain('engine');
      d.write(agent, (w, s) => s.items.setStatus(w, { id, status: 'done' }));
    } else {
      d.fails(agent, (w, s) => s.items.setStatus(w, { id, status: 'done' }), 'engine_owned');
      expect.soft(err.message).not.toContain(close);
      expect(err.message).toMatch(/checks.*engine/i);
    }
  } finally {
    d.cleanup();
  }
});
