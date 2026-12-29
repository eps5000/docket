// Shared setup and planned observations. Live results are in RUN.md.
import { fixtures } from './fixtures.mjs';

export const journeys = [
  {
    id: 'J3',
    name: 'Honest endings',
    needs: 'Fresh seeded instance. Check DKT-618 for the merge and dependant tail.',
    async prepare(io) {
      const f = fixtures(io);
      await f.configureSync();
      const ctx = await f.build(['No PR', 'Partial exit', 'Finish the comparison'], true);
      return { f, ctx };
    },
    steps: [
      'Finish clean builder without PR. Read producer digest and ticket activity for one actionable notice and verify Ready.',
      'Claim returned ticket with replacement, supply checked evidence, park complete and ingest queued then merged PR. Verify Done and dependant unblocked.',
      'Claim second ticket, supply checked evidence, park partial and ingest merge. Check close stays held through reconciliation. Link remainder to third ticket and verify close.',
    ],
  },
  {
    id: 'J1',
    name: 'Producer continuity',
    needs:
      'DKT-625 and real producer loss in each phase. Review needs an eligible packet on this disposable.',
    async prepare(io) {
      const f = fixtures(io);
      return { f, ctx: await f.planning('replacement') };
    },
    steps: [
      'Lose producer in Planning, then Build, then Review. Capture refusal verbatim each time.',
      'Use only its named route with the recorded differently written replacement. Record run IDs, phase and approvals before and after each claim.',
      'Finish through release gates without owner or host intervention in the takeover.',
    ],
  },
  {
    id: 'J2',
    name: 'Full reset',
    needs: 'Retest after DKT-842. DKT-621 concerns older epics only.',
    async prepare(io) {
      const f = fixtures(io);
      return { f, ctx: await f.build() };
    },
    steps: [
      'Record approved outcomes, set, verification and builder. Back to Planning and check all invalidated, with no pin.',
      'Undo immediately and compare approvals, status and runs. Reset the restored epic again for re-approval.',
      'Release builder, reclaim producer, re-approve unchanged documents, verify anew and observe both Ready without further owner writes.',
    ],
  },
  {
    id: 'J4',
    name: 'PR feedback',
    needs:
      'Seeded sync and distinct attended and unattended tickets. DKT-612 gaps 1–2 defer FR-008 to DKT-631.',
    async prepare(io) {
      const f = fixtures(io);
      await f.configureSync();
      return { f, ctx: await f.build(['Failed head', 'Unattended queue exit']) };
    },
    steps: [
      'Sync queued, failed, identical failed for the claimed ticket. Compare event cursors and worker delivery for exactly one alert.',
      'On the unclaimed ticket sync entered then left while still open. Verify one producer alert and no merge.',
      'Cite the recorded FR-008 gap. Do not attempt a GitHub mutation.',
    ],
  },
  {
    id: 'J5',
    name: 'Scope withdrawal',
    needs:
      'DKT-605 and DKT-534. DKT-554 is in this build. Check DKT-566 resume separately when parked.',
    async prepare(io) {
      const f = fixtures(io);
      const ctx = await f.build();
      return { f, ctx, scope: await f.scopeQuestion(ctx) };
    },
    steps: [
      'Confirm epic question form names the mid-flight ticket. Withdraw it as producer. Check Needs you and ticket workflow_state together.',
      'Require scope_check with no empty owner wait. Recheck the scope, record a fresh pass and readiness and verify advancement.',
      'Repeat with queued scope decision and absent producer, and check blocking readiness gaps prevent Ready.',
    ],
  },
];

// Later drivers supply the observations and assertions. There is no default success path.
export async function withJourney(id, port, observe, record) {
  const journey = journeys.find((j) => j.id === id);
  if (!journey || typeof observe !== 'function' || typeof record !== 'function')
    throw Error('A known journey, live observer and evidence writer are required.');
  const { withSeededInstance } = await import('./disposable.mjs');
  await withSeededInstance(
    port,
    async (io) => {
      const setup = await journey.prepare(io);
      await observe(io, setup);
    },
    (event) => record({ journey: id, ...event }),
  );
}
