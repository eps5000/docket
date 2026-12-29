import assert from 'node:assert/strict';
export const project = 'JNY';
const outcome = 'Export the visible rows in order.';
const head = 'a'.repeat(40);
const repo = 'journeys/seeded-export';
const branch = (id) => 'fixture/' + id.toLowerCase() + '-export';
export const ticketInput = (epic, title) => ({
  project,
  epic,
  type: 'Implementation',
  title,
  status: 'planning',
  outcome_md: outcome,
  acceptance: ['Only visible rows are included.', 'Row order is preserved.'],
  shared: 'none',
  estimate: { build: 1, review: 0.5, land: 0.25 },
});
export const partialExit = {
  outcome: 'partial',
  left: [
    {
      text: 'Check row order',
      why: 'Export not inspected',
      needs: 'Compare the exported rows to the visible rows',
    },
  ],
};

export function prFacts(id, number, now = Date.now()) {
  const at = (delta) => new Date(now + delta).toISOString();
  const entered = { kind: 'entered', source: 'mergify_label', at: at(-2000) };
  const left = { ...entered, kind: 'left', at: at(0) };
  const queued = {
    kind: 'pr',
    key: repo + '#' + number,
    repo,
    number,
    title: id + ' export',
    head_branch: branch(id),
    head_sha: head,
    state: 'open',
    draft: false,
    ci: 'pending',
    merged_at: null,
    opened_at: at(-3000),
    remote_updated_at: entered.at,
    related_keys: [],
    additions: 1,
    deletions: 0,
    queue_events: [entered],
  };
  const failed = { ...queued, ci: 'failed', remote_updated_at: at(-1000) };
  const dropped = {
    ...queued,
    ci: 'passed',
    remote_updated_at: left.at,
    queue_events: [entered, left],
  };
  const merged = {
    ...dropped,
    state: 'merged',
    merged_at: left.at,
    merged_sha: 'b'.repeat(40),
    base_branch: 'main',
    default_branch: 'main',
  };
  return { queued, failed, dropped, merged };
}
export const batch = (pr) => ({ records: [pr], run: { ok: true, interval_ms: 60000 } });

export function fixtures({ call, api, record, coordinatorSession }) {
  const get = (path) => api('GET', path);
  let producerRole = 'producer';
  const producer = (tool, args) => call(producerRole, tool, args);
  function useProducer(ctx, role, run_id) {
    assert(role && run_id);
    producerRole = role;
    ctx.run_id = run_id;
  }
  const create = async (input) => {
    const { item } = await producer('create_item', input);
    assert.match(item.id, /^JNY-\d+$/);
    return item.id;
  };
  async function observe(id, step, role = producerRole) {
    const { context } = await call(role, 'get_context', { id, budget: 'large' });
    assert.equal(context.item.id, id);
    assert(context.workflow_state, 'Missing workflow_state at ' + step);
    record({ step, id, status: context.item.status, workflow_state: context.workflow_state });
    return context;
  }
  async function planning(coordinator) {
    const epic = await create({
      project,
      type: 'Epic',
      title: 'Visible rows export',
      outcome_md: outcome,
      status: 'planning',
      acceptance: [outcome],
    });
    const claim = { id: epic, agent_label: 'export-producer' };
    if (coordinator) {
      const { item } = await producer('get_item', { id: epic, view: 'summary' });
      await producer('update_item', {
        id: epic,
        expected_version: item.version,
        producer: claim.agent_label,
      });
      const session_id = await coordinatorSession(coordinator);
      assert(session_id);
      claim.orchestrator = { name: coordinator, session_id };
    }
    const { run_id } = await producer('claim_lead', claim);
    assert(run_id);
    await observe(epic, 'Planning');
    return { epic, run_id };
  }
  async function approve({ epic: id, run_id }, form, option) {
    const { question_id } = await producer('ask_owner', {
      id,
      run_id,
      form,
      reach: 'epic',
      question: 'Approve this export planning record?',
      context: outcome,
      why_it_matters: 'The team needs a confirmed boundary.',
      options: [
        {
          label: option,
          description: 'Confirm the record.',
          consequences: 'Continue planning.',
          recommended: true,
        },
        {
          label: 'Request changes',
          description: 'Revise the record.',
          consequences: 'Keep planning open.',
        },
      ],
      recommendation_reason: 'The record matches the export outcome.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: option,
        boundary: 'This epic only.',
      },
    });
    assert(question_id);
    const { set } = await get('/api/items/' + id + '/questions?open=' + question_id);
    const expected_version = set?.questions.find((q) => q.id === question_id)?.version;
    assert(Number.isInteger(expected_version), 'Missing question version');
    await api('POST', '/api/items/' + id + '/answer', { question_id, expected_version, option });
    await producer('get_item', { id, run_id });
  }
  async function approveSet(ctx) {
    await approve(ctx, { kind: 'confirm_outcomes', outcomes: outcome }, 'Confirm outcomes');
    if (!ctx.documents) {
      ctx.documents = [];
      for (const name of ['spec.md', 'plan.md', 'prototype.html']) {
        const { document_version_id } = await producer('put_document', {
          item_id: ctx.epic,
          run_id: ctx.run_id,
          kind: 'planning',
          name,
          content_text: name.endsWith('.html')
            ? '<button>Export visible rows</button>'
            : '# ' + name + '\n' + outcome,
        });
        assert(document_version_id);
        ctx.documents.push({ name, document_version_id });
      }
    }
    await approve(
      ctx,
      { kind: 'approve_planning_set', documents: ctx.documents },
      'Approve planning set',
    );
    await observe(ctx.epic, 'approved set');
  }
  async function verify(ctx, id, note) {
    const { run_id } = await call('verifier', 'start_run', {
      id: ctx.epic,
      parent_run_id: ctx.run_id,
      agent_label: 'export-verifier',
    });
    assert(run_id);
    await call('verifier', 'add_note', { id, run_id, ...note });
    await call('verifier', 'finish_run', { run_id, result: 'finished', summary: note.text });
    return observe(id, 'verified ' + note.text);
  }
  async function readiness(ctx) {
    await verify(ctx, ctx.epic, {
      readiness: 'pass',
      tickets: ctx.tickets,
      text: 'Checked current export plan and tickets.',
    });
    for (const id of [ctx.epic, ...ctx.tickets]) {
      const state = await observe(id, 'after verification');
      assert.equal(state.item.status, 'ready', id + ' did not reach Ready unaided');
    }
  }
  async function ready(titles, dependency = false) {
    const ctx = await planning();
    await approveSet(ctx);
    ctx.tickets = [];
    for (const title of titles) ctx.tickets.push(await create(ticketInput(ctx.epic, title)));
    if (dependency)
      await producer('link_items', {
        from: ctx.tickets[0],
        to: ctx.tickets[1],
        type: 'blocks',
        satisfied_when: 'merged',
      });
    await readiness(ctx);
    return ctx;
  }
  async function claim(id, role, producer) {
    const workspace = { branch: branch(id), path: '/fixture/' + id };
    const { run_id } = await call(role, 'claim_lead', {
      id,
      agent_label: role,
      producer,
      branch: workspace.branch,
      workspace,
    });
    assert(run_id);
    await call(role, 'heartbeat', {
      run_id,
      workspace: { dirty: false, head_sha: head, pushed_sha: head },
    });
    await observe(id, 'claimed by ' + role, role);
    return { id, run_id, role };
  }
  async function build(titles = ['Export visible rows'], dependency = false) {
    const ctx = await ready(titles, dependency);
    ctx.builder = await claim(ctx.tickets[0], 'builder');
    assert.equal((await observe(ctx.epic, 'Build')).item.status, 'progress');
    return ctx;
  }
  async function reset({ epic }) {
    const path = '/api/items/' + epic;
    const { item } = await get(path);
    const { mutation_id } = await api('PATCH', path, {
      expected_version: item.version,
      status: 'planning',
    });
    assert(mutation_id);
    await observe(epic, 'Back to Planning');
    return mutation_id;
  }
  async function undo(epic, mutation) {
    await api('POST', '/api/mutations/' + mutation + '/undo');
    return observe(epic, 'undo reset');
  }
  async function noPr({ builder: { id, role, run_id }, epic }) {
    await call(role, 'finish_run', {
      run_id,
      result: 'finished',
      summary: 'Inspected visible rows without opening a PR.',
    });
    await observe(id, 'finished without PR');
    await get('/api/items/' + id + '/activity');
    await producer('get_digest', { project });
    await producer('get_item', { id: epic, view: 'full' });
  }
  async function reopen(ctx) {
    const id = ctx.builder.id;
    assert.equal((await observe(id, 'before replacement claim')).item.status, 'ready');
    return claim(id, 'replacement');
  }
  async function complete({ role, run_id, id }) {
    await call(role, 'park_run', {
      run_id,
      reason: 'Waiting for merge',
      waiting_on: {},
      exit: { outcome: 'complete' },
    });
    return observe(id, 'parked with complete exit');
  }
  async function partial({ role, run_id, id }) {
    await call(role, 'park_run', {
      run_id,
      reason: 'Waiting for export comparison',
      waiting_on: {},
      exit: partialExit,
    });
    return observe(id, 'parked with unfinished work');
  }
  async function configureSync() {
    await api('PUT', '/api/settings/github', { enabled: true });
    await api('PUT', '/api/settings/github/projects/' + project, {
      github_repo: repo,
      branch_rule: 'warn',
      branch_exempt: [],
    });
  }
  async function sync(id, pr) {
    assert.equal(pr.head_branch, branch(id));
    const result = await api('POST', '/api/sync/github', batch(pr));
    assert.equal(result.accepted, 1);
    assert.equal(result.ignored, 0);
    const page = await get('/api/items/' + id + '/activity?limit=200');
    assert.equal(page.next_cursor, null, 'Read remaining pages before counting alerts');
    return page.activity;
  }
  async function failedTwice(id, number) {
    const { queued, failed } = prFacts(id, number);
    return [await sync(id, queued), await sync(id, failed), await sync(id, failed)];
  }
  async function unattendedExit(id, number) {
    const { queued, dropped } = prFacts(id, number);
    return [await sync(id, queued), await sync(id, dropped)];
  }
  async function scopeQuestion(ctx) {
    const id = await create(ticketInput(ctx.epic, 'Handle hidden rows in export'));
    const { item } = await producer('get_item', { id, view: 'summary' });
    await producer('update_item', {
      id,
      expected_version: item.version,
      midflight_reason: 'planning_miss',
      midflight_note: 'The export plan omitted a hidden column request.',
    });
    await observe(id, 'triaged');
    await verify(ctx, id, {
      text: 'Reading the title as including hidden rows would contradict the visible-only export.',
      scope: 'fail',
      scope_reasons: ['letter'],
    });
    const { set } = await get('/api/items/' + ctx.epic + '/questions');
    const matching = set.questions.filter(
      (q) => q.item_id === ctx.epic && q.form?.scope_decision?.ticket_id === id,
    );
    assert.equal(matching.length, 1, 'Expected one matching epic scope question');
    const [question] = matching;
    const question_id = question.id;
    assert.equal(
      question?.form?.scope_decision?.ticket_id,
      id,
      'Scope question names another ticket or form unavailable',
    );
    return { id, question_id };
  }
  async function withdraw(ctx, { id, question_id }) {
    await producer('withdraw_decision', {
      run_id: ctx.run_id,
      question_id,
      reason: 'Recheck against the visible-only export requirement.',
    });
    await get('/api/needs-you');
    return observe(id, 'scope question withdrawn');
  }
  async function recheck(ctx, id) {
    return verify(ctx, id, {
      text: 'The explicit acceptance criteria exclude hidden rows. The earlier scope reading followed the title alone.',
      scope: 'pass',
      scope_reasons: ['letter', 'spirit'],
    });
  }
  async function settle(from, to) {
    await producer('link_items', {
      from,
      to,
      type: 'relates',
      reason: 'Verify the outstanding export comparison here.',
    });
    return observe(from, 'linked remaining work');
  }
  async function closeEvidence({ role, id, run_id }, checks) {
    assert(checks.length && checks.every((check) => check.state === 'pass' && check.evidence));
    await call(role, 'set_checks', { id, run_id, checks });
  }
  async function merge(id, number) {
    const { queued, merged } = prFacts(id, number);
    await sync(id, queued);
    await sync(id, merged);
    return observe(id, 'merged via sync');
  }
  async function review({ epic: id, run_id }, packet) {
    await producer('declare_human_review', {
      id,
      run_id,
      items: ['Review the visible-row export.'],
    });
    await producer('submit_packet', { ...packet, id, run_id });
    const state = await observe(id, 'Review');
    assert.equal(state.item.status, 'review');
    return state;
  }
  return {
    recheck,
    useProducer,
    reopen,
    complete,
    settle,
    closeEvidence,
    merge,
    review,
    planning,
    approveSet,
    readiness,
    ready,
    claim,
    build,
    reset,
    undo,
    observe,
    verify,
    noPr,
    partial,
    configureSync,
    sync,
    failedTwice,
    unattendedExit,
    scopeQuestion,
    withdraw,
  };
}
