import { expect, it } from 'vitest';
import { startDomain } from '../us1-helpers.js';
import { newTicket, packetArgs, statusOf } from '../us3-helpers.js';

it.each([
  { scope: 'running epic', build: true, release: false, manual: false },
  { scope: 'running epic', build: false, release: false, manual: true },
  { scope: 'running epic', build: true, release: true, manual: false },
  { scope: 'running epic', build: false, release: true, manual: true },
  { scope: 'standalone', build: true, release: false, manual: true },
])(
  'nothing_declared in $scope with build writes $build and release writes $release',
  ({ scope, build, release, manual }) => {
    const d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' } });
    try {
      const epic = scope === 'running epic' ? newTicket(d, { type: 'Epic' }).id : undefined;
      const { id, agent } = newTicket(d, { epic });
      if (epic) expect(statusOf(d, epic).status).toBe('progress');
      expect(statusOf(d, id).status).toBe('progress');
      // Change ownership only after the same claimed, in-progress fixture is ready.
      d.server.runtime.config.engineWrites = [
        ...(build ? ['build' as const] : []),
        ...(release ? ['release' as const] : []),
      ];
      const err = d.fails(agent, (w, s) => s.packets.submit(w, packetArgs(id)), 'validation');
      expect(err.details).toMatchObject({ reason: 'nothing_declared' });
      // §5.87: even with both writers active, only the ticket's own route wins.
      expect(err.message).not.toMatch(/release checks/i);
      const close = 'set_status "done"';
      if (manual) {
        expect(err.message).toContain(close);
        expect(err.message).not.toContain('engine');
        d.write(agent, (w, s) => s.items.setStatus(w, { id, status: 'done' }));
      } else {
        d.fails(agent, (w, s) => s.items.setStatus(w, { id, status: 'done' }), 'engine_owned');
        expect.soft(err.message).not.toContain(close);
        expect(err.message).toMatch(
          /Build checks.*delivery gates.*engine.*workflow_state\.next_action/,
        );
      }
    } finally {
      d.cleanup();
    }
  },
);

it('chooses Release ahead of Build and manual closure for the epic itself', () => {
  const d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' } });
  try {
    const { id, agent } = newTicket(d, { type: 'Epic' });
    const child = newTicket(d, { epic: id });
    d.write(child.agent, (w, s) => s.items.setStatus(w, { id: child.id, status: 'done' }));
    d.server.runtime.config.engineWrites = ['build', 'release'];
    const err = d.fails(
      agent,
      (w, s) => s.packets.submit(w, packetArgs(id, { built_from_commit: 'a'.repeat(40) })),
      'validation',
    );
    expect(err.details).toMatchObject({ reason: 'nothing_declared' });
    expect(err.message).toMatch(/agent check.*release checks/);
    expect(err.message).not.toMatch(/Build checks|set_status/);
  } finally {
    d.cleanup();
  }
});
