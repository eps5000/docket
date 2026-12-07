import assert from 'node:assert/strict';
import test from 'node:test';
import { inventoryAcrossRuns, runBudgetStop as stop } from './stop.mjs';

const target = () => ({
  state: 'stop',
  run_id: 'run_1',
  item_id: 'DKT-1',
  dispatch_id: 'ctx_1',
  orca_run_id: 'run_orca',
  orca_task_id: 'task_1',
  orca_session_id: 'structured:session_1',
  path: 'C:/work/dkt-1',
  contract_document_version_id: 'dv_1',
  sample: {
    status: 'complete',
    observed_at: '2026-12-07T00:00:00.000Z',
    source_age_ms: 1000,
    fresh_input: 10,
    cached_input: 0,
    output: 5,
    turns: 1,
    collection_lag_ms: 3,
  },
});
const worker = (stopped = false) => ({
  dispatch: {
    id: 'ctx_1',
    runId: 'run_orca',
    taskId: 'task_1',
    assigneeHandle: 'agent_1',
    processIncarnation: 'structured:session_1',
    creatorDispatchId: 'ctx_coordinator',
    hostScope: { kind: 'local' },
    status: stopped ? 'failed' : 'running',
    completedAt: stopped ? '2026-12-07T00:00:01.000Z' : null,
  },
  projection: {
    id: 'ctx_1',
    dispatchId: 'ctx_1',
    runId: 'run_orca',
    taskId: 'task_1',
    role: 'worker',
    parent: { taskId: 'task_coordinator' },
    workspace: { id: 'repo::C:/work/dkt-1' },
    host: { kind: 'local' },
    liveness: { verdict: stopped ? 'not_live' : 'live' },
  },
  worker: {
    dispatchId: 'ctx_1',
    worktreeId: 'repo::C:/work/dkt-1',
    state: stopped ? 'failed' : 'running',
    residualResources: [],
  },
  observation: { status: stopped ? 'ended' : 'live', exactWorker: true, addressable: !stopped },
  terminalResource: {
    ownerDispatchId: 'ctx_1',
    endpointIncarnation: 'structured:session_1',
    terminalHandle: 'agent_1',
    worktreeId: 'repo::C:/work/dkt-1',
  },
});
const inventory = async () => ({
  complete: true,
  scope: 'all',
  workers: [
    {
      dispatchId: 'ctx_1',
      taskId: 'task_1',
      terminalState: 'retained',
      agentTerminalHandle: 'agent_1',
      resource: { worktreeId: 'repo::C:/work/dkt-1' },
    },
  ],
});
const taskTree = async () => ({
  runId: 'run_orca',
  legacyReadOnly: false,
  count: 2,
  tasks: [
    {
      id: 'task_coordinator',
      run_id: 'run_orca',
      parent_id: null,
      task_title: 'Coordinate Docket',
      dispatch_id: 'ctx_coordinator',
    },
    {
      id: 'task_1',
      run_id: 'run_orca',
      parent_id: 'task_coordinator',
      task_title: 'Implement DKT-1',
      dispatch_id: 'ctx_1',
      assignee_handle: 'agent_1',
      status: 'dispatched',
    },
  ],
});
const runBudgetStop = (runId, ports) => stop(runId, { taskList: taskTree, ...ports });

test('a fully matching producer Dispatch is refused by Orca task identity', async () => {
  let stops = 0;
  const producer = await taskTree();
  producer.tasks[1].task_title = 'Produce DKT-1';
  const result = await runBudgetStop('run_1', {
    readBudget: async () => target(),
    workerShow: async () => worker(),
    workerList: inventory,
    taskList: async () => producer,
    workerStop: async () => {
      stops++;
      return { processAction: 'closed_agent_terminal' };
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('a task with any child dispatch is not a leaf stop target', async () => {
  let stops = 0;
  const tree = await taskTree();
  tree.tasks.push({
    id: 'task_child',
    run_id: 'run_orca',
    parent_id: 'task_1',
    task_title: 'Verify DKT-1',
    dispatch_id: 'ctx_child',
    assignee_handle: 'agent_child',
    status: 'completed',
  });
  tree.count = tree.tasks.length;
  const result = await runBudgetStop('run_1', {
    readBudget: async () => target(),
    workerShow: async () => worker(),
    workerList: inventory,
    taskList: async () => tree,
    workerStop: async () => {
      stops++;
      return { processAction: 'closed_agent_terminal' };
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('a custody inventory that changes between pre-stop reads holds', async () => {
  let reads = 0,
    stops = 0;
  const other = {
    dispatchId: 'ctx_elsewhere',
    taskId: 'task_elsewhere',
    runId: 'run_other',
    terminalState: 'retained',
    agentTerminalHandle: 'agent_elsewhere',
    resource: { worktreeId: 'repo::C:/work/elsewhere' },
    projection: { workspace: { id: 'repo::C:/work/elsewhere' }, parent: null },
  };
  const result = await runBudgetStop('run_1', {
    readBudget: async () => target(),
    workerShow: async () => worker(),
    workerList: async () => ({
      ...(await inventory()),
      workers: [
        ...(await inventory()).workers,
        { ...other, terminalState: ++reads === 1 ? 'retained' : 'active' },
      ],
    }),
    workerStop: async () => {
      stops++;
      return { processAction: 'closed_agent_terminal' };
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('the Orca inventory queries all nonreleased terminals across Runs', async () => {
  const calls = [];
  const self = (await inventory()).workers[0];
  const other = {
    dispatchId: 'ctx_other',
    taskId: 'task_other',
    runId: 'run_elsewhere',
    terminalState: 'retained',
    agentTerminalHandle: 'agent_other',
    resource: { worktreeId: 'repo::C:/work/dkt-1' },
    projection: { workspace: { id: 'repo::C:/work/dkt-1' }, parent: null },
  };
  const result = await inventoryAcrossRuns('run_orca', async (args) => {
    calls.push(args);
    if (args.includes('--run'))
      return { scope: { run: 'run_orca' }, workers: [self], page: { total: 1, hasMore: false } };
    const state = args[args.indexOf('--terminal-state') + 1];
    return {
      scope: { source: 'all' },
      workers: state === 'retained' ? [other] : [],
      page: { total: state === 'retained' ? 1 : 0, hasMore: false },
    };
  });
  assert.equal(result.complete, true);
  assert.equal(
    result.workers.some((row) => row.dispatchId === 'ctx_other'),
    true,
  );
  assert.equal(calls.filter((args) => args.includes('--terminal-state')).length, 5);
  assert.equal(
    calls
      .filter((args) => args.includes('--terminal-state'))
      .every((args) => !args.includes('--run')),
    true,
  );
  const bad = await inventoryAcrossRuns('run_orca', async (args) =>
    args.includes('--run')
      ? { scope: { run: 'run_orca' }, workers: [self], page: { total: 1, hasMore: false } }
      : { scope: { source: 'bound' }, workers: [], page: { total: 0, hasMore: false } },
  );
  assert.equal(bad.complete, false);
});

test('a Docket task aimed at an idle producer Dispatch cannot stop it', async () => {
  let stops = 0;
  const result = await runBudgetStop('run_1', {
    readBudget: async () => ({
      ...target(),
      orca_task_id: 'task_producer',
      orca_session_id: 'structured:producer',
    }),
    workerShow: async () => worker(),
    workerList: inventory,
    workerStop: async () => {
      stops++;
      return { processAction: 'closed_agent_terminal' };
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('a root coordinator Dispatch cannot be treated as a task worker', async () => {
  let stops = 0;
  const root = worker();
  root.dispatch.creatorDispatchId = null;
  root.projection.parent = null;
  const result = await runBudgetStop('run_1', {
    readBudget: async () => target(),
    workerShow: async () => root,
    workerList: inventory,
    workerStop: async () => {
      stops++;
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('a worker from another Orca Run on the same worktree blocks the stop', async () => {
  let stops = 0;
  const other = {
    dispatchId: 'ctx_other',
    taskId: 'task_other',
    runId: 'run_other',
    terminalState: 'retained',
    agentTerminalHandle: 'agent_other',
    resource: { worktreeId: 'repo::C:/work/dkt-1' },
    projection: { workspace: { id: 'repo::C:/work/dkt-1' }, parent: null },
  };
  const result = await runBudgetStop('run_1', {
    readBudget: async () => target(),
    workerShow: async () => worker(),
    workerList: async (_runId, acrossRuns) =>
      !acrossRuns
        ? inventory()
        : { ...(await inventory()), workers: [...(await inventory()).workers, other] },
    workerStop: async () => {
      stops++;
      return { processAction: 'closed_agent_terminal' };
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('one exact stop and handoff; replay performs no second command', async () => {
  let stopCalls = 0;
  let recorded = false;
  let clock = 0;
  const ports = {
    clock: () => clock,
    workerList: inventory,
    readBudget: async () => (recorded ? { ...target(), state: 'stopped' } : target()),
    workerShow: async () => worker(stopCalls > 0),
    workerStop: async () => {
      stopCalls++;
      clock = 37;
      return { processAction: 'closed_agent_terminal' };
    },
    recordStop: async (_id, body) => {
      assert.equal(body.stop_latency_ms, 37);
      recorded = true;
      return { state: 'stopped', next_actor: 'producer' };
    },
  };
  assert.equal((await runBudgetStop('run_1', ports)).state, 'stopped');
  assert.equal((await runBudgetStop('run_1', ports)).state, 'stopped');
  assert.equal(stopCalls, 1);
});

test('a helper appearing during worker-stop reports collateral and never writes success', async () => {
  for (const workerState of ['failed', 'running']) {
    let stops = 0;
    let reads = 0;
    let records = 0;
    const extra = {
      dispatchId: 'ctx_new_helper',
      taskId: 'task_new_helper',
      runId: 'run_orca',
      workerState,
      dispatchStatus: workerState === 'failed' ? 'failed' : 'running',
      terminalState: 'retained',
      agentTerminalHandle: 'agent_new_helper',
      resource: { worktreeId: 'repo::C:/work/dkt-1' },
      projection: { parent: { taskId: 'task_1' }, workspace: { id: 'repo::C:/work/dkt-1' } },
    };
    const result = await runBudgetStop('run_1', {
      readBudget: async () => target(),
      workerShow: async () => worker(stops > 0),
      workerList: async () => {
        const before = await inventory();
        return { ...before, workers: ++reads < 3 ? before.workers : [...before.workers, extra] };
      },
      workerStop: async () => {
        stops++;
        return { processAction: 'closed_agent_terminal' };
      },
      recordStop: async () => {
        records++;
        return { state: 'stopped' };
      },
    });
    assert.equal(result.state, 'hold');
    assert.equal(result.reason, 'collateral_stop');
    assert.deepEqual(result.evidence?.unexpected_dispatches, ['ctx_new_helper']);
    assert.equal(stops, 1);
    assert.equal(records, 0);
  }
});

test('the stopped worker must retain its own worktree custody after the fence', async () => {
  let reads = 0;
  let stops = 0;
  let records = 0;
  const result = await runBudgetStop('run_1', {
    readBudget: async () => target(),
    workerShow: async () => worker(stops > 0),
    workerList: async () => {
      const before = await inventory();
      return ++reads < 3
        ? before
        : { ...before, workers: [{ ...before.workers[0], terminalState: 'released' }] };
    },
    workerStop: async () => {
      stops++;
      return { processAction: 'closed_agent_terminal' };
    },
    recordStop: async () => {
      records++;
      return { state: 'stopped' };
    },
  });
  assert.equal(result.reason, 'collateral_stop');
  assert.deepEqual(result.evidence?.changed_dispatches, ['ctx_1']);
  assert.equal(records, 0);
});

test('uncertain or changed worker identity never runs a stop command', async () => {
  let stopCalls = 0;
  const ports = {
    workerList: inventory,
    readBudget: async () => target(),
    workerShow: async () => ({ ...worker(), worker: { dispatchId: 'ctx_other' } }),
    workerStop: async () => {
      stopCalls++;
    },
    recordStop: async () => {
      throw Error('unexpected');
    },
  };
  assert.equal((await runBudgetStop('run_1', ports)).state, 'hold');
  assert.equal(stopCalls, 0);
});

test('a dispatch with owned helpers is held before worker-stop', async () => {
  let stops = 0;
  const result = await runBudgetStop('run_1', {
    workerList: inventory,
    readBudget: async () => target(),
    workerShow: async () => ({
      ...worker(),
      worker: { ...worker().worker, residualResources: [{ kind: 'helper', id: 'ctx_other' }] },
    }),
    workerStop: async () => {
      stops++;
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('an active child or another worker on the worktree holds before worker-stop', async () => {
  for (const extra of [
    {
      dispatchId: 'ctx_child',
      taskId: 'task_child',
      terminalState: 'active',
      projection: { parent: { taskId: 'task_1' }, workspace: { id: 'repo::C:/work/other' } },
      resource: { worktreeId: 'repo::C:/work/other' },
      agentTerminalHandle: 'agent_child',
    },
    {
      dispatchId: 'ctx_sibling',
      taskId: 'task_other',
      terminalState: 'retained',
      projection: { parent: { taskId: 'task_other' }, workspace: { id: 'repo::C:/work/dkt-1' } },
      resource: { worktreeId: 'repo::C:/work/dkt-1' },
      agentTerminalHandle: 'agent_sibling',
    },
  ]) {
    let stops = 0;
    const result = await runBudgetStop('run_1', {
      readBudget: async () => target(),
      workerShow: async () => worker(),
      workerList: async () => ({
        complete: true,
        workers: [...(await inventory()).workers, extra],
      }),
      workerStop: async () => {
        stops++;
      },
    });
    assert.equal(result.state, 'hold');
    assert.equal(stops, 0);
  }
});

test('a descendant helper behind a released child still holds the parent stop', async () => {
  let stops = 0;
  const rows = [
    ...(await inventory()).workers,
    {
      dispatchId: 'ctx_child',
      taskId: 'task_child',
      terminalState: 'released',
      projection: { parent: { taskId: 'task_1' }, workspace: { id: 'repo::C:/work/other' } },
    },
    {
      dispatchId: 'ctx_grandchild',
      taskId: 'task_grandchild',
      terminalState: 'active',
      projection: { parent: { taskId: 'task_child' }, workspace: { id: 'repo::C:/work/third' } },
      resource: { worktreeId: 'repo::C:/work/third' },
      agentTerminalHandle: 'agent_grandchild',
    },
  ];
  const result = await runBudgetStop('run_1', {
    readBudget: async () => target(),
    workerShow: async () => worker(),
    workerList: async () => ({ complete: true, workers: rows }),
    workerStop: async () => {
      stops++;
    },
  });
  assert.equal(result.state, 'hold');
  assert.equal(stops, 0);
});

test('an ended Orca session cannot be reclassified as a budget stop', async () => {
  let stopCalls = 0;
  const result = await runBudgetStop('run_1', {
    workerList: inventory,
    readBudget: async () => target(),
    workerShow: async () => worker(true),
    workerStop: async () => {
      stopCalls++;
    },
  });
  assert.equal(result.reason, 'custody_unknown');
  assert.equal(stopCalls, 0);
});

test('an ambiguous stop receipt holds without retry or a Docket handoff', async () => {
  let stops = 0;
  let writes = 0;
  const result = await runBudgetStop('run_1', {
    workerList: inventory,
    readBudget: async () => target(),
    workerShow: async () => worker(),
    workerStop: async () => {
      stops++;
      throw Error('stop outcome unknown');
    },
    recordStop: async () => {
      writes++;
    },
  });
  assert.equal(result.reason, 'stop_unknown');
  assert.equal(stops, 1);
  assert.equal(writes, 0);
});

test('a worker that ends between the live read and fence is not marked as a budget stop', async () => {
  let writes = 0;
  const result = await runBudgetStop('run_1', {
    workerList: inventory,
    readBudget: async () => target(),
    workerShow: async () => worker(),
    workerStop: async () => ({ processAction: 'no_process_action' }),
    recordStop: async () => {
      writes++;
    },
  });
  assert.equal(result.reason, 'stop_unverified');
  assert.equal(writes, 0);
});

test('stale sample and concurrent finish do not stop or hand off', async () => {
  let stopCalls = 0;
  for (const state of ['unknown', 'ended']) {
    const result = await runBudgetStop('run_1', {
      workerList: inventory,
      readBudget: async () => ({ ...target(), state }),
      workerShow: async () => worker(),
      workerStop: async () => {
        stopCalls++;
      },
      recordStop: async () => {
        throw Error('unexpected');
      },
    });
    assert.equal(result.state, 'hold');
  }
  assert.equal(stopCalls, 0);
});

test('a contradictory stop state with incomplete coverage holds before Orca', async () => {
  let shows = 0;
  const result = await runBudgetStop('run_1', {
    workerList: inventory,
    readBudget: async () => ({ ...target(), sample: { status: 'stale', observed_at: null } }),
    workerShow: async () => {
      shows++;
    },
  });
  assert.equal(result.reason, 'usage_unknown');
  assert.equal(shows, 0);
});

test('below threshold and warning stay with the worker', async () => {
  for (const state of ['within_budget', 'warning']) {
    const result = await runBudgetStop('run_1', {
      workerList: inventory,
      readBudget: async () => ({ ...target(), state, next_actor: 'worker' }),
      workerShow: async () => {
        throw Error('unexpected');
      },
    });
    assert.equal(result.state, state);
    assert.equal(result.next_actor, 'worker');
  }
});

test('changed counters under the same collection timestamp hold before stop', async () => {
  let reads = 0;
  let stops = 0;
  const result = await runBudgetStop('run_1', {
    workerList: inventory,
    readBudget: async () => {
      reads++;
      const first = target();
      return reads === 1 ? first : { ...first, sample: { ...first.sample, output: 6 } };
    },
    workerShow: async () => worker(),
    workerStop: async () => {
      stops++;
    },
  });
  assert.equal(result.reason, 'pre_stop_changed');
  assert.equal(stops, 0);
});
