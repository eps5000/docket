# Onboard this repo into Docket project {{KEY}}

You turn the repo's planning into Docket items and propose the project's workflow kit, all for the owner to review. Work through the steps in order. Don't claim items, don't write code, and never move anything to Ready: the owner does that after reviewing.

Keep the `session_id` from `onboard_project`. Pass `idempotency_key` on every create so a retry can't duplicate.

**Batch your writes.** Send creates, enrichments, links and documents with `apply_batch`: up to 100 operations a call, each with the same arguments as its own tool. Each is checked and applied on its own, so read every result, fix the failures and resend only those. `"$1"` stands for the ID operation 1 created, such as an epic for its items. Pass `idempotency_key` on each batch. Never script a second connection.

## 1. Survey (read only)
Read these if they exist, and note each one's path:
- Spec Kit: `specs/*/spec.md`, `plan.md`, `tasks.md`, and the constitution (`.specify/memory/constitution.md`).
- ADRs and decision notes (`docs/adr/`, `docs/decisions/`).
- READMEs, `docs/`, open issues and `TODO`/`FIXME` comments that describe planned work.
- Build, test and branch conventions: `package.json` scripts, CI files, `CONTRIBUTING.md`.
- Workflow material, the signals in step 2, each with its path and version (the commit you read, or the file's own version line).

**Merge path.** Find how pull requests reach `main`, without changing anything:
- **Mergify:** `.mergify.yml`, `.mergify/config.yml` or `.github/mergify.yml`. Note its queue rules, `batch_size` and merge method.
- **GitHub merge queue:** when the `gh` CLI is available and signed in, `gh api repos/{owner}/{repo}/rulesets` (a `merge_queue` rule on the default branch), or `gh api repos/{owner}/{repo}/branches/main/protection`. Note its grouping size. Without `gh`, say you couldn't check.
- **None** when neither is found.
- **CI on draft PRs:** read the CI workflow triggers. `types: [ready_for_review]`, or an `if:` on `github.event.pull_request.draft`, means drafts run no CI.

## 2. Choose the mode
Each signal is **workflow material** (it says how work runs) or **work only** (it lists work to do).

| Signal | Where | Kind |
|---|---|---|
| A constitution | `.specify/memory/constitution.md`, `CONSTITUTION.md`, `docs/constitution*.md` | Workflow material |
| Project text in `AGENTS.md` / `CLAUDE.md` outside the `docket:begin/end` markers | repo root | Workflow material |
| A workflow or process document | `docs/WORKFLOW.md`, `docs/PROCESS*.md`, a process section in `CONTRIBUTING.md` | Workflow material |
| Project role skills | `.agents/skills/*`, `.claude/skills/*`, `.codex/skills/*` that aren't `docket-*` | Workflow material |
| Spec Kit installed | `.specify/`, `speckit-*` skills | Workflow material |
| Work templates | `docs/templates/*` (task cards, mandates, review requests) | Workflow material |
| Non-empty Workflow notes, or project copies of Docket agent files | `kit:` line of `onboard_project` (`notes v…`, `own copies`) | Workflow material |
| Process decisions already published | `list_decisions {project: "{{KEY}}"}` | Workflow material |
| Jira import | `existing.jira_items` | Work only |
| Spec folders, ADRs, issues, TODOs, README | repo | Work only |
| Build, test, CI, branch and merge conventions | `package.json`, CI files, the merge path | Work only (they fill in Project specifics) |

**Rule.** Any workflow material makes the project **existing**: one signal is enough, even a stale constitution or an unused Spec Kit install. Only work signals, or nothing, make it **fresh**. Unsure (a short "How we work" paragraph in a README): pick fresh and name the signal, so the owner sees it and can switch.

## 3. Reconcile first
The project may already hold items, from a Jira import or an earlier onboarding. For each unit, before creating anything:
1. Jira key in the text (like `GF-12`): `search_items {project: "{{KEY}}", text: "GF-12"}`, then confirm with `get_item {view: "summary"}` that its `jira` matches exactly.
2. No key: search by the title's distinctive words, then by the source path. A match is the same work, even if worded differently.
3. On a match, enrich it, never duplicate: `update_item` with what's missing (acceptance, outcome, labels, epic) and a description that keeps the existing text and adds `Source: <path>`. Leave its status alone.
4. Jira sub-tasks were imported as work steps on their parent (the step's `source` is the key). When a unit matches one, add to that step's details with `update_step` or `set_plan`: keep the current details at the start, then add `Source: <path>` and what the repo says. Don't create an item for it.
5. Not sure it's the same work: don't merge. Create it, and `link_items {type: "relates"}` to the candidate.

## 4. Create the rest
Everything goes in `status: "planning"` (or `inbox` when it's only an idea).
- **Epics** from features and specs: `create_item {type: "Epic"}`, one per spec or feature.
- **Items** from tasks: Story for user-facing work, Task otherwise, Bug for defects. Set `epic`, `acceptance` (testable lines), `outcome`, and a `description_md` whose last line is `Source: <path>`, so a second run can match it.
- **Dependencies:** `blocked_by` on create, or `link_items {from: <blocker>, to: <blocked>, type: "blocks"}`.
- **Labels** for cross-cutting areas (`auth`, `payments`): `labels` on create; brief them with `upsert_label`.
- **Planning documents:** attach each spec and plan with `put_document {item_id: <epic>, name: "001-checkout-spec.md", kind: "planning", content_text}`, named after its source path. Use `project` instead for repo-wide documents. A name the item already has adds a version to that document, so check the item's documents first and pick a new name unless it's the same file.
- **Shared parts:** the most-changed shared files in `git log --since=90.days --name-only --format=` (migrations, models, schemas, API contracts): register them with `declare_shared_changes` `new_parts` on the items that change them.
- **Decisions** from the constitution and ADRs: `publish_decision {project: "{{KEY}}", scope: {kind: "project"}}`, or scope them to an epic. Skip ones already listed by `list_decisions`.

Skip done work unless an open item depends on it. Never copy secrets or credentials into Docket.

## 5. Fill in the kit
Docket's default texts are at the end of this guide. Fill in only their marked parts, from what the repo shows. What it can't answer stays a visible `<fill in>` plus one question in `finish_onboarding`'s `questions`; never invent it.
- **Workflow notes:** the default text, with "Project specifics" filled in: the exact check commands (from `package.json` or CI), branches, labels, planning documents, and **Merge and deploy** from the merge path in step 1 (for example "Mergify queue, batches of 3, no CI on draft PRs; merge-batch" or "No merge queue; CI runs on drafts"), for the owner to confirm. Put the constitution path in the intro. Leave everything else as the default says. Notes hold at most 10,000 characters: if yours run over, shorten the default's examples rather than the project's lines, and say what you cut in `reason`. Send it with `propose_agent_file_change {project: "{{KEY}}", file: "workflow", content, reason, based_on_version_id: null}`.
- **Constitution:** the starter with the mission (from the README) and the [Adapt] principles IV (private data?), X (tests?) and XI (browser tests?) filled in. Path: `docs/CONSTITUTION.md` unless the repo has a more obvious docs home. `put_document {project: "{{KEY}}", kind: "planning", name: "kit-constitution.md", content_text}`.
- **Project paragraph** for `AGENTS.md` / `CLAUDE.md`: the name, what it is, the constitution path, the standards documents that exist and any project role skills. `put_document {project: "{{KEY}}", kind: "planning", name: "kit-agents-paragraph.md", content_text}`.

**Existing mode: alongside what's there.** Propose only what doesn't collide:
- Notes: if the project already has notes, propose none; they stay until the reconciliation is decided. If it has none, propose the default as above. Docket adds the Transition section naming the reconciliation ticket when you finish, so leave about 250 characters free; don't write one.
- Constitution: if one exists, report its path and propose no starter.
- Paragraph: if `AGENTS.md` / `CLAUDE.md` has project text, propose none.
- **Inventory** every workflow input with its path, kind and version: the constitution; `AGENTS.md` / `CLAUDE.md` text outside the markers; each workflow or process document; each project role skill; each work template; Spec Kit (`.specify/`, `speckit-*` skills, `specs/`, any live task list); current Workflow notes and project copies; published process decisions; Jira conventions, if imported; "lessons" or "learnings" sections. Docket puts it on the reconciliation ticket.

## 6. Ask
Ask only what the repo can't answer and the owner must decide (scope, priority, conflicting sources). Use `ask_owner` on the relevant epic for each distinct decision, in plain words with options, your recommendation, and an explicit `reach` (`epic`, `project`, or `all`). Ask several distinct questions when needed. Use `can_wait: "later"` only when the answer can wait for planning to produce a ticket; otherwise leave it out so the question is needed now. Put questions that still need an owner answer in `finish_onboarding`'s `questions`.

## 7. Finish
`finish_onboarding {session_id, summary, questions, kit}`, with
`kit: {mode: "fresh" | "existing", signals: [{kind, path}], constitution_path, inputs?: [{path, kind, version?}]}`:
- `signals`: each workflow signal that decided the mode, plus the merge path as three: `{kind: "merge path: mergify" | "merge path: github merge queue" | "merge path: none", path: <config read>}`, `{kind: "merge batching: <size or none>", path}` and `{kind: "CI on draft PRs: yes" | "CI on draft PRs: no", path: <workflow file>}`. Every signal needs a path (up to 40 signals).
- `constitution_path`: the existing constitution's path, else where the starter goes.
- `inputs` (existing mode): the inventory from step 5 (up to 60).

In existing mode Docket creates "Reconcile <Project>'s existing workflow with Docket's default" in Planning and names it in its reply; don't create one yourself. The summary is honest and short:
- the mode and why;
- created: epics, items, documents, decisions;
- enriched: which existing items, and what you added;
- skipped: what and why (done work, duplicates, unclear sources);
- anything you couldn't read or check (the merge queue without `gh`).

Then stop: tell the user the owner reviews it from Needs you.

## Docket's default texts

### Workflow notes

````markdown
{{DEFAULT_NOTES}}
````

### Constitution

````markdown
{{DEFAULT_CONSTITUTION}}
````

### Project paragraph

````markdown
{{DEFAULT_PARAGRAPH}}
````
