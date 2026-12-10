import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
});
afterEach(async () => {
  await h.close();
});

describe('DKT-364 open ticket packet', () => {
  it.each(['lead', 'child'] as const)(
    'keeps a GF-595-shaped UI review with the owner after its %s packet run finishes',
    async (packetRun) => {
      const id = (
        expectOk(
          await h.call('create_item', {
            project: 'RCP',
            type: 'Implementation',
            title: 'UI review: visual foundations',
            status: 'planning',
            outcome_md: 'The owner judges the redesigned screens on Dev.',
            acceptance: [
              'The packet names the Dev build and walkthrough.',
              'The owner records a UI judgment or deferral.',
              'Findings become linked follow-ups.',
            ],
            shared: 'none',
          }),
        ).structured.item as { id: string }
      ).id;
      const runId = expectOk(await h.call('claim_lead', { id, agent_label: 'ui-reviewer' }))
        .structured.run_id as string;
      const packetRunId =
        packetRun === 'lead'
          ? runId
          : (expectOk(
              await h.call(
                'start_run',
                { id, parent_run_id: runId, agent_label: 'packet-builder' },
                h.b,
              ),
            ).structured.run_id as string);
      const packetClient = packetRun === 'lead' ? h.a : h.b;
      expectOk(
        await h.call('declare_human_review', {
          id,
          run_id: runId,
          items: [
            'Judge the Projects page.',
            'Judge the new project and project home.',
            'Judge unavailable and not-found states.',
          ],
        }),
      );
      const packet = expectOk(
        await h.call(
          'submit_packet',
          {
            id,
            run_id: packetRunId,
            built_from_commit: 'a'.repeat(40),
            estimate: '10 min',
            how: ['Verify target: Dev http://127.0.0.1:7421 version aaaaaaaaaaaa.'],
            checked: [],
          },
          packetClient,
        ),
      ).structured;
      expect((packet.item as { status: string }).status).toBe('review');

      expectOk(
        await h.call(
          'finish_run',
          {
            run_id: packetRunId,
            result: 'finished',
            summary: 'Packet submitted for owner judgment.',
            exit: { outcome: 'complete' },
          },
          packetClient,
        ),
      );
      const item = expectOk(await h.call('get_item', { id, view: 'full' })).structured.item as {
        status: string;
        workflow_state: {
          phase: string;
          substatus: string;
          next_owner: string;
          next_action: string;
        };
        packets: { state: string }[];
      };
      expect(item.packets.at(-1)?.state).toBe('open');
      expect(item.status).toBe('review');
      expect(item.workflow_state).toMatchObject({
        phase: 'build',
        substatus: 'checkpoint',
        next_owner: 'owner',
        next_action: `Review the planned checkpoint on ${id}`,
      });

      const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
      });
      expect(unlock.status).toBe(200);
      const cookies = parseSetCookies(unlock);
      const ownerHeaders = {
        cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
        'x-docket-csrf': cookies.docket_csrf!.value,
      };
      const review = await h.server.app.request(`${ORIGIN}/api/review/${id}`, {
        headers: ownerHeaders,
      });
      expect(review.status).toBe(200);
      const current = (await review.json()) as {
        packet: { round: number; items: { hr_item_id: string }[] };
      };
      const decision = await h.server.app.request(`${ORIGIN}/api/review/${id}/decisions`, {
        method: 'POST',
        headers: { ...ownerHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          round: current.packet.round,
          verdicts: current.packet.items.map(({ hr_item_id }) => ({ hr_item_id, kind: 'approve' })),
        }),
      });
      expect(decision.status).toBe(200);
      const decided = expectOk(await h.call('get_item', { id, view: 'full' })).structured.item as {
        workflow_state: { next_owner: string | null };
        packets: { state: string }[];
      };
      expect(decided.packets.at(-1)?.state).toBe('decided');
      expect(decided.workflow_state.next_owner).not.toBe('owner');
    },
  );
});
