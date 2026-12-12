import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderResult } from '@docket/shared';
import { runAdmission } from '../../src/domain/run-admission.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false, env: { DOCKET_EPIC_RUN_CAP: '3', DOCKET_RUN_ADMISSION: '2' } });
  addProject(d, 'RCP');
});
afterEach(() => d.cleanup());

const worker = () => d.agent('codex');
const item = (epic?: string) => {
  const id = d.write(worker(), (w, s) =>
    s.items.create(w, {
      project: 'RCP',
      type: 'Implementation',
      title: 'Synthetic ticket',
      priority: 2,
      status: 'planning',
      ...(epic ? { epic } : {}),
    }),
  ).id;
  forceStatus(d, id, 'ready');
  return id;
};
const epic = () => {
  const id = d.write(worker(), (w, s) =>
    s.items.create(w, {
      project: 'RCP',
      type: 'Epic',
      title: 'Synthetic epic',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  forceStatus(d, id, 'progress');
  return id;
};
const claim = (id: string, dispatched = false) =>
  d.write(worker(), (w, s) =>
    s.runs.claim(w, {
      id,
      ...(dispatched ? { orchestrator: { name: 'orca', dispatch_id: `ctx_${id}` } } : {}),
    }),
  ).run_id;

describe('DKT-91 run admission', () => {
  it('uses the configured cap when saved notes omit the switch', () => {
    d.write(OWNER_ACTOR, (w, s) =>
      s.agentFiles.putWorkflow(w, {
        key: 'RCP',
        content_md: '# Project workflow\n\n## Switches\n- Solo mode: off\n',
        expected_version: 0,
      }),
    );
    expect(runAdmission(d.server.runtime.db, d.server.runtime.config, 'RCP', null)).toMatchObject({
      per_epic: 3,
      source: 'config',
    });
    d.write(OWNER_ACTOR, (w, s) =>
      s.agentFiles.putWorkflow(w, {
        key: 'RCP',
        content_md: '## Switches\n- Epic run cap: too many\n',
        expected_version: 1,
      }),
    );
    expect(runAdmission(d.server.runtime.db, d.server.runtime.config, 'RCP', null)).toMatchObject({
      per_epic: 4,
      source: 'workflow_notes',
    });
  });

  it('uses config without a switch, counts every active agent lead, and frees a parked slot', () => {
    const e = epic();
    const runs = [claim(item(e)), claim(item(e), true), claim(item(e))];
    const fourth = item(e);
    const error = d.fails(worker(), (w, s) => s.runs.claim(w, { id: fourth }), 'conflict');
    expect(error.message).toContain(`${e} already has 3 active runs (cap 3, from config)`);
    expect(error.details?.admission).toMatchObject({
      global: 2,
      per_epic: 3,
      active_global: 1,
      active_epic: 3,
      source: 'config',
    });
    d.write({ ...worker(), run_id: runs[0] }, (w, s) =>
      s.runs.park(w, {
        run_id: runs[0]!,
        reason: 'Waiting on an external decision',
        waiting_on: {},
      }),
    );
    expect(claim(fourth)).toMatch(/^run_/);
    expect(runAdmission(d.server.runtime.db, d.server.runtime.config, 'RCP', e).active_epic).toBe(
      3,
    );
  });

  it('uses the saved switch, but keeps the global config cap on Orca dispatches only', () => {
    const e = epic();
    d.write(OWNER_ACTOR, (w, s) =>
      s.agentFiles.putWorkflow(w, {
        key: 'RCP',
        content_md: '## Switches\n- Epic run cap: 6\n',
        expected_version: 0,
      }),
    );
    claim(item(e), true);
    claim(item(e), true);
    const third = item(e);
    const refused = d.fails(
      worker(),
      (w, s) =>
        s.runs.claim(w, { id: third, orchestrator: { name: 'orca', dispatch_id: 'ctx_third' } }),
      'conflict',
    );
    expect(refused.details?.admission).toMatchObject({
      global: 2,
      per_epic: 6,
      active_global: 2,
      active_epic: 2,
      source: 'workflow_notes',
    });
    claim(third);
    expect(d.services.digest.get(d.read(), { project: 'RCP' }).admission).toBe(
      `6 per epic (Workflow notes) · 2 global (config) · ${e} 3 active`,
    );
  });

  it('counts a Settings total per project while the config fallback remains host-wide', () => {
    addProject(d, 'GF');
    const gfItem = () => {
      const id = d.write(worker(), (w, s) =>
        s.items.create(w, {
          project: 'GF',
          type: 'Implementation',
          title: 'Gameflow ticket',
          priority: 2,
          status: 'planning',
        }),
      ).id;
      forceStatus(d, id, 'ready');
      return id;
    };
    claim(gfItem(), true);
    claim(gfItem(), true);
    expect(runAdmission(d.server.runtime.db, d.server.runtime.config, 'RCP', null)).toMatchObject({
      global: 2,
      global_source: 'config',
      active_global: 2,
    });
    d.server.runtime.db.sqlite
      .prepare("UPDATE worker_settings SET total_workers = 2 WHERE project_key = 'RCP'")
      .run();
    expect(runAdmission(d.server.runtime.db, d.server.runtime.config, 'RCP', null)).toMatchObject({
      global: 2,
      global_source: 'settings',
      active_global: 0,
    });
    claim(item(), true);
    claim(item(), true);
    const third = item();
    const refused = d.fails(
      worker(),
      (w, s) =>
        s.runs.claim(w, {
          id: third,
          orchestrator: { name: 'orca', dispatch_id: 'ctx_third_rcp' },
        }),
      'conflict',
    );
    expect(refused.message).toContain('from Settings');
  });

  it('never caps the owner, even after an epic and Orca dispatches reach their limits', () => {
    const e = epic();
    claim(item(e), true);
    claim(item(e), true);
    claim(item(e));
    const ownerTicket = item(e);
    expect(d.write(OWNER_ACTOR, (w, s) => s.runs.claim(w, { id: ownerTicket })).run_id).toMatch(
      /^run_/,
    );
  });

  it('renders exactly one admission line in empty full and delta digests', () => {
    const full = d.services.digest.get(d.read(), { project: 'RCP' });
    const delta = d.services.digest.get(d.read(), { project: 'RCP', cursor: full.cursor });
    for (const digest of [full, delta]) {
      const text = renderResult('get_digest', digest, { args: { project: 'RCP' } });
      expect(text.match(/^admission:/gm)).toHaveLength(1);
      expect(text).toContain(
        'admission: 3 per epic (config) · 2 global (config) · 0 active in epics',
      );
    }
  });

  it('names an open epic with zero active runs in the admission line', () => {
    const e = epic();
    expect(d.services.digest.get(d.read(), { project: 'RCP' }).admission).toBe(
      `3 per epic (config) · 2 global (config) · ${e} 0 active`,
    );
  });
});
