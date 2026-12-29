/**
 * What a client receives for Docket's tools (owner decision 40; MCP_SPEC §3
 * Compact definitions), through a real `tools/list`. Definitions are resent to
 * the model on every call, so a total budget and a per-tool cap keep them from
 * creeping back. Tokens are characters ÷ 4, as in MCP_SPEC §3.2.
 *
 * Before decision 40 (49 tools, measured on main at 5e462d0): 39,545 tokens for
 * a structured client (Codex got this one too), 12,990 for text-only Claude Code.
 */
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { measureTaskStart } from '@docket/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_RESULT_MODES, startHarness, tokens, type ContractHarness } from './harness.js';

export const BEFORE_STRUCTURED = 39_545;
export const BEFORE_TEXT = 12_990;
/**
 * Exact reviewed 57-tool head 6457fad: 15,886 structured / 11,800 text-only.
 * The 58th tool is the bounded authenticated same-run reconnect path. Its
 * description was shortened and the no-run_id schema excludes an idempotency
 * key. Exact new catalogs: 16,108 structured / 11,942 text-only, measured from
 * the old/new tools-list snapshots with JSON.stringify and characters / 4.
 * Caps leave only 22 / 18 tokens of margin. The per-tool cap is unchanged.
 *
 * DKT-60 slice 1 (DKT-63; BUILD_SPEC §14 decision 70): update_item `producer`
 * and `move_acceptance`, update_human_review `move_to_check`, submit_packet
 * `built_from_documents` and their copy, measured from the tools-list snapshots
 * before and after: 16,108 → 16,310 structured (+202), 11,942 → 12,136
 * text-only (+194). Each cap rose by exactly that, keeping the 22 / 18 margin;
 * the owner approved at most about 500 text-only tokens for all of DKT-60
 * (dec_01M8MQCFHR8N0446FSWGH1ZNBN), so about 306 remain for DKT-73.
 *
 * DKT-60 slices 2-4 (DKT-73; BUILD_SPEC §14 decision 70): update_item
 * `midflight_reason`, `midflight_note` and `postmortem` (lean), add_note
 * `readiness` and `tickets`, publish_decision `provenance` and `relayed_from`,
 * finish_onboarding `kit` (lean) and their copy, plus the onboard_project
 * and get_digest output fields, measured from the tools-list snapshots before
 * and after: 16,310 → 16,584 structured (+274), 12,136 → 12,378 text-only
 * (+242). Each cap rose by exactly that, keeping the 22 / 18 margin: 436 of
 * the owner's about 500 text-only tokens for DKT-60 are used.
 *
 * DKT-114 shared follow-up contract (DKT-119; BUILD_SPEC §14 decision 75):
 * optional add_note recipient and short digest/ask_owner copy, measured from
 * the before/after tools/list snapshots: 16,584 → 16,633 structured (+49),
 * 12,378 → 12,412 text-only (+34). Both caps rose by exactly those deltas,
 * preserving 22 / 18 tokens of margin. The owner-approved ~64 text tokens
 * remaining after DKT-60 now have ~30 left for the later DKT-114 tickets.
 *
 * DKT-143 adds link_items.reason (required for relates) and trims that tool's
 * description. Measured text-only: 12,412 → 12,419 (+7); structured:
 * 16,633 → 16,645 (+12). The caps stay 12,430 / 16,655.
 *
 * DKT-158 adds release_lead `take_over`, report_commit `clean` and a sentence on
 * each (+46 text-only, +47 structured), paid for by shorter wording in
 * update_item, recovery_report, get_item, get_digest, add_note,
 * publish_decision, get_changes, create_item, set_status, heartbeat,
 * update_run_status, submit_packet, get_agent_files, apply_batch, claim_lead
 * and get_context. Measured: 12,419 → 12,420 text-only (+1), 16,645 → 16,647
 * structured (+2). The caps stay 12,430 / 16,655.
 *
 * DKT-134 (DKT-131; BUILD_SPEC §14 T33): heartbeat and update_run_status take
 * an optional `phase` and `check_in_minutes`, and both descriptions were
 * rewritten to say so (replacing DKT-158's shortened wording). Measured from
 * the before/after tools/list snapshots on main 5e8d528: text-only
 * 12,420 → 12,513 (+93), structured 16,647 → 16,739 (+92). Both caps rose by
 * exactly that, keeping the 10 / 8 margin, under dec_01M8SG6KKYJC27FE0E50XYF54A
 * (DKT-131 producer decision: measured raises up to 300 text tokens across that
 * epic; 207 remain).
 *
 * DKT-153 (DKT-151 T1; BUILD_SPEC §14 T35) adds only the get_digest
 * `planning_requested` output field. Measured on main 909fe07 (after DKT-134):
 * text-only 12,513 → 12,513 (unchanged); structured 16,739 → 16,749 (+10).
 * The structured cap rose by exactly that, 16,747 → 16,757 (producer decision
 * on DKT-153); the text-only cap stays 12,523.
 *
 * DKT-155 (DKT-151 T3; BUILD_SPEC §14 T40, producer decision
 * dec_01M8R8Z2VEPC9K1JY5RZQTQY15 G4): set_checks gains optional
 * after_review and its concise description names the flag. Measured against
 * main 3afafa4 (after DKT-154): text-only 12,505 → 12,514 (+9), structured
 * 16,741 → 16,750 (+9). Both caps rise by exactly 9, preserving their
 * existing margins and staying within G4's 50 / 60 token limits.
 *
 * DKT-36 names exact no-claim session answer delivery in ask_owner copy.
 * Measured against merged main 6ee504a1: text-only 12,521 → 12,517 (-4),
 * structured 16,766 → 16,762 (-4). The existing caps, 12,532 / 16,766,
 * still hold; neither cap rises (15 / 4 tokens of remaining margin).
 *
 * DKT-231 adds set_decision_build and two publish_decision inputs. Measured
 * against this branch's prior 58-tool catalog: text-only 12,517 → 12,689
 * (+172), structured 16,762 → 16,992 (+230). Caps rise to 12,700 / 17,000,
 * leaving 11 / 8 tokens of margin. The DKT-231 decision audit and skill
 * reminder are recorded on the ticket and in its agent-file proposal.
 *
 * DKT-235 adds only the optional get_digest cross_epic_links output field.
 * Measured with that field absent/present on this branch: text-only 12,689 →
 * 12,689 (+0), structured 16,992 → 17,001 (+9). The structured cap rises by
 * exactly 9 to 17,009, preserving its eight-token margin; text stays 12,700.
 */
/**
 * DKT-239 clarifies list_shared_parts scope in its description (Planning is on
 * the ticket). Measured text-only 12,689 → 12,708 (+19), structured 17,001 →
 * 17,020 (+19). Caps rise by exactly 19 to retain 11 / 8 tokens of margin.
 */
/** DKT-246 adds the optional Planning substatus to bounded reads: 17,020 → 17,030
 * structured (+10), text-only 12,708 → 12,708 (+0). Keep the eight-token margin. */
/** DKT-334: a bounded proposed_grant input and shorter ask_owner copy move the
 * tools/list catalogs from 12,613 → 12,628 text-only and 17,013 → 17,028
 * structured (+15 each), measured against current main. Both existing caps
 * still hold; the complete proposal is validated by the server. */
/** DKT-335: reason and settlement_plan inputs, per-gap read fields, and shorter
 * update_item copy move catalogs from 12,628 → 12,631 text-only and 17,028 →
 * 17,031 structured (+3 each). Existing caps still hold. */
/** DKT-338: ask_owner role copy retains its answer-read hint and moves the
 * 59-tool catalogs from 12,631 → 12,636 text-only and 17,031 → 17,036
 * structured (+5 each).
 * Existing 12,719 / 17,038 caps do not rise. */
/** DKT-206 T87, after DKT-290: typed owner steps plus five concise tool
 * descriptions move 12,632 → 12,600 text and 17,032 → 17,000 structured.
 * Details remain in docket-worker and docket-coordinator references; both caps stay. */
/** DKT-365 (docs/decisions/DKT-365.md): the optional `estimate { build, review, land }`
 * on create_item and update_item, and one create_item sentence naming it, measured
 * against main 4377b026: text-only 12,594 → 12,689 (+95), structured 17,001 → 17,096
 * (+95). The structured cap rises by exactly 95, 17,038 → 17,133, keeping its
 * 37-token margin; the text-only cap still holds (30 left). Per tool: create_item
 * 572 → 625, update_item 705 → 745 of the unchanged 750 cap. */
/** DKT-446: start_run dispatch/head_sha and its short copy move tools/list
 * 12,718 -> 12,767 text (+49), 17,133 -> 17,182 structured (+49).
 * Caps rise to the exact measured catalogs after trimming the description. */
/** DKT-647 (docs/decisions/DKT-647.md): ask_owner gains reach, rule, can_wait, replaces
 * and agreed. The plain half of gap and the lengths of its permission fields go, which
 * pays for them. Measured against main bdaedc3f: text-only 12,766 → 12,756 (-10),
 * structured 17,181 → 17,171 (-10); ask_owner alone 539 → 529. Both caps fall to one
 * token under that main, so the list stays shorter than before (SC-006 of DKT-306) and
 * 9 tokens are left for the rest of the epic. */
/** DKT-570 (docs/decisions/DKT-570.md): the place `all` (every project) in the decision scope of
 * publish_decision and list_decisions, measured against main 14a6164d: structured 17,170 →
 * 17,173 (+3, the 3 tokens DKT-647 kept for it), text-only 12,755 → 12,758 (+3). No cap rises.
 * DKT-306's changes so far: -10 (DKT-647) + 3 = -7, so the list is shorter than before (SC-006). */
/** DKT-657 (docs/decisions/DKT-657.md): submit_packet's agreed, withdraw_decision's packet_id and
 * its packet result are paid for by not advertising the lengths of submit_packet's lines (checked
 * on receipt) and shorter copy for both tools. Measured against main fe637496: structured 17,169 →
 * 17,168 (-1), text-only 12,758 → 12,750 (-8). No cap rises; the list is no longer (SC-006). */
/** DKT-806: adding the host-only exact discard tool after trimming its copy and
 * keeping its required inputs lean. Measured 59-tool main: 17,178 structured /
 * 12,752 text-only; 60-tool head: 17,480 / 12,949. Caps rise only to the measured
 * totals from 17,180 / 12,765; see docs/decisions/DKT-806.md. */
/** DKT-816 restores ordinary client limits to the DKT-306 planning baseline. */
// DKT-840: even trimmed descriptions cannot fit the typed config union in
// 16 text and 5 structured tokens. Raise 12,715 and 17,130 to measured totals.
const STRUCTURED_BUDGET = 17_852;
const TEXT_BUDGET = 13_324;
const ASK_OWNER_STRUCTURED_MAX = 529;
/** DKT-254 T93, after DKT-206: project_override and proposal_id plus trimmed
 * copy move text 12,600 → 12,594 and structured 17,000 → 17,001. Caps unchanged. */
/** DKT-328: owner-only set_status override and its event type add 13 tokens to
 * the PR #660 main catalogs: text 12,613 → 12,626; structured 17,013 → 17,026.
 * Both stay within the existing caps. */
const PER_TOOL_CAP = 750;
/** DKT-259: known inputs/outputs plus shorter copy: text 12,693 → 12,615;
 * structured 17,024 → 17,020 against the previous main measurement. */
/** DKT-269: two named terminal facts add 3 catalog tokens: text 12,615 →
 * 12,618, structured 17,020 → 17,023; both existing caps still hold. */
/** DKT-301 (S2 task 2; BUILD_SPEC §14 T65): the get_digest `next_to_start` output field, measured
 * from the tools/list catalogs before and after: text-only 12,605 → 12,605 (+0, outputs are
 * not sent to text-only clients), structured 17,000 → 17,005 (+5); the get_digest tool alone
 * 99 → 99 text, 386 → 391 structured. Neither cap rises. The digest text itself grows by one
 * line, `next to start: none` or `next to start: DKT-3 · rank 5 · needs a producer`: on the 300-item
 * STR project 796 → 801 of its 1,000 tokens (full), 47 → 52 (quiet delta). */
const DIGEST_TOOL_STRUCTURED_MAX = 391;
/** DKT-308: five shared-part kinds in existing input/output enums change the
 * reviewed 59-tool catalogs from 12,606 to 12,618 text-only (+12) and 17,006
 * to 17,018 structured (+12). Caps remain 12,719 / 17,038. */
/** DKT-311 (BUILD_SPEC §14 T71): concise typed-key copy changes the reviewed
 * 59-tool catalogs from 12,618 to 12,613 text-only (-5) and 17,018 to 17,013
 * structured (-5), measured as ceil(JSON.stringify(tools/list).length / 4).
 * The 12,719 / 17,038 caps and 750 per-tool cap do not rise. */

const size = (list: readonly Tool[]) => tokens(JSON.stringify(list));
/** DKT-372: measured catalog text 12,689 -> 12,692 (+3), structured
 * 17,096 -> 17,100 (+4) after trimming start_run copy; caps unchanged. */
/** DKT-390: conditional get_changes input, result and concise copy measure
 * text 12,692 -> 12,706 (+14), structured 17,100 -> 17,121 (+21).
 * Existing 12,719 / 17,133 caps retain 13 / 12 tokens; no raise. */
/** DKT-396: recovery inputs and explicit claim/start opt-in plus shorter copy
 * measure text 12,706 -> 12,715 (+9), structured 17,121 -> 17,130 (+9).
 * Existing 12,719 / 17,133 caps retain 4 / 3 tokens; no raise. */
/** DKT-445: add_note.to worker and concise copy measure text 12,715 -> 12,718
 * (+3), structured 17,130 -> 17,133 (+3), from the before/after tools-list
 * snapshots with ceil(JSON.stringify(list).length / 4). No cap raise. */

let h: ContractHarness;
let text: Tool[];
let codex: Tool[];
let structured: Tool[];

beforeAll(async () => {
  h = await startHarness({ seed: false, env: PRODUCT_RESULT_MODES });
  text = (await h.a.listTools()).tools;
  codex = (await h.b.listTools()).tools;
  const other = await h.connect({ name: 'another-client', version: '1.0.0' });
  structured = (await other.listTools()).tools;
  if (process.env.DOCKET_TOKEN_MEASURE === '1')
    console.info(`tool catalog: text ${size(text)}, structured ${size(structured)}`);
  if (process.env.DOCKET_TOKEN_MEASURE === '1') {
    const machines = new Set(['save_worker_machine', 'list_worker_machines']);
    for (const list of [text, structured])
      console.info(
        'DKT-840 baseline',
        size(list.filter((t) => !machines.has(t.name))),
        list.filter((t) => machines.has(t.name)).map((t) => [t.name, tokens(JSON.stringify(t))]),
      );
  }
});
afterAll(async () => {
  await h.close();
});

describe('tool definition budgets (decision 40)', () => {
  it('lists discard only for the relay and retains all other tools in both modes', async () => {
    const relay = await h.connect({ name: 'docket-relay', version: '1.0.0' });
    const names = (await relay.listTools()).tools.map((tool) => tool.name);
    const discard = 'record_question_relay_discard';
    expect(names).toHaveLength(62);
    expect(names).toContain(discard);
    for (const tools of [structured, text, codex]) {
      expect.soft(tools.map((tool) => tool.name)).toEqual(names.filter((name) => name !== discard));
    }
  });

  it.each([
    ['worker', 14_324],
    ['planner', 13_990],
    ['producer', 14_393],
  ] as const)('keeps %s core within its DKT-306 UTF-8 byte baseline', (role, limit) => {
    const path = new URL(`../../../skills/docket-${role}/SKILL.md`, import.meta.url);
    expect(readFileSync(path).byteLength).toBeLessThanOrEqual(limit);
  });

  it('repeats a complete controlled task-start inventory in both tool modes', () => {
    const workerSkill = readFileSync(
      fileURLToPath(new URL('../../../skills/docket-worker/SKILL.md', import.meta.url)),
      'utf8',
    );
    const system = 'Controlled start fixture: build only the named task and report exact evidence.';
    const brief =
      'DKT-280 contract v1; base origin/main; edit the named files; run the focused contract tests; hand the exact head to DKT-281 and DKT-282.';
    const context =
      'DKT-280: task contract, ownership and budgets. Read BUILD_SPEC section 5.62 and MCP_SPEC section 5.4. No other spec sections are loaded.';
    const componentTokens = (value: string) => Math.ceil(value.length / 4);
    const components = {
      system_tokens: componentTokens(system),
      brief_tokens: componentTokens(brief),
      skills_tokens: componentTokens(workerSkill),
      context_tokens: componentTokens(context),
      other_tokens: 0,
    };
    const textStart = measureTaskStart({ ...components, tool_catalog_tokens: size(text) });
    const structuredStart = measureTaskStart({
      ...components,
      tool_catalog_tokens: size(structured),
    });
    expect(textStart.task_specific_tokens).toBeLessThan(10_000);
    expect(structuredStart.task_specific_tokens).toBe(textStart.task_specific_tokens);
    expect(structuredStart.all_in_tokens - textStart.all_in_tokens).toBe(
      size(structured) - size(text),
    );
    if (process.env.DOCKET_TOKEN_MEASURE === '1')
      console.info(
        `controlled task start: components ${JSON.stringify(components)}; text all-in ${textStart.all_in_tokens}; structured all-in ${structuredStart.all_in_tokens}; task-specific ${textStart.task_specific_tokens}`,
      );
  });
  it('keeps the get_digest definition and text cost of next_to_start measured', async () => {
    const digestTool = (list: readonly Tool[]) =>
      tokens(JSON.stringify(list.find((t) => t.name === 'get_digest')));
    expect(digestTool(text)).toBeLessThanOrEqual(99);
    expect(digestTool(structured)).toBeLessThanOrEqual(DIGEST_TOOL_STRUCTURED_MAX);
    const stress = await startHarness({ stress: true });
    try {
      const full = (await stress.call('get_digest', { project: 'STR' })) as {
        content: { text: string }[];
        structuredContent?: { cursor: string };
      };
      const fullText = full.content[0]!.text;
      expect(fullText).toContain('next to start: none');
      // DKT-227: 805 → 813 on STR when bounded owner targets enter digest text.
      expect(tokens(fullText)).toBeLessThanOrEqual(813);
      const cursor = String(
        (
          stress.server.runtime.db.sqlite.prepare('SELECT max(seq) AS m FROM events').get() as {
            m: number;
          }
        ).m,
      );
      const quiet = (await stress.call('get_digest', { project: 'STR', cursor })) as {
        content: { text: string }[];
      };
      expect(tokens(quiet.content[0]!.text)).toBeLessThanOrEqual(55);
    } finally {
      await stress.close();
    }
  });
  it('reports before and after', () => {
    const row = (name: string, before: number, after: number) =>
      `${name}: ${before} → ${after} (${Math.round((1 - after / before) * 100)}% less)`;
    console.log(
      [
        row('Claude Code (text-only)', BEFORE_TEXT, size(text)),
        row('Codex (text-only since decision 40)', BEFORE_STRUCTURED, size(codex)),
        row('Other clients (structured)', BEFORE_STRUCTURED, size(structured)),
      ].join('\n'),
    );
  });

  it(`a structured client gets at most ${STRUCTURED_BUDGET} tokens: about 60% less than before`, () => {
    expect(size(structured)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
  });

  it(`text-only clients (Claude Code, Codex) get at most ${TEXT_BUDGET} tokens`, () => {
    expect(size(text)).toBeLessThanOrEqual(TEXT_BUDGET);
    expect(size(codex)).toBe(size(text));
    expect(size(codex)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
  });

  it(`ask_owner costs at most ${ASK_OWNER_STRUCTURED_MAX} tokens (DKT-647)`, () => {
    const tool = structured.find((t) => t.name === 'ask_owner');
    expect(tokens(JSON.stringify(tool))).toBeLessThanOrEqual(ASK_OWNER_STRUCTURED_MAX);
  });

  it(`no tool costs more than ${PER_TOOL_CAP} tokens`, () => {
    const over = structured
      .map((t) => [t.name, tokens(JSON.stringify(t))] as const)
      .filter(([, n]) => n > PER_TOOL_CAP);
    expect(over).toEqual([]);
  });

  it('keeps what an agent needs to call a tool: required fields, enums and limits', () => {
    const byName = (name: string) => text.find((t) => t.name === name)!;
    type Field = { enum?: unknown[]; maxLength?: number; default?: unknown };
    const props = (name: string) => byName(name).inputSchema.properties as Record<string, Field>;
    expect(byName('set_status').inputSchema.required).toEqual(['id', 'status']);
    expect(props('set_status').status!.enum).toContain('done');
    expect(props('create_item').title!.maxLength).toBe(200);
    expect(props('get_context').budget!.default).toBe('medium');
    expect(byName('claim_lead').description).toContain('seam_conflict');
    expect(byName('claim_lead').description).toContain('design_review');
    expect(byName('recovery_report').description).toContain('never prune');
  });
});
