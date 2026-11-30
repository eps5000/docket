# Onboarding a project

**Read when:** The owner asks you to set up a project or onboard a repo into one.
**Don't read when:** The project is already onboarded and you're dispatching work.

1. **If the project has Jira tickets,** ask the owner to run the Jira import first (Settings → Projects). Onboarding then enriches those tickets instead of duplicating them.
2. **Call `onboard_project { key, name }`.** It creates the project (`name` is needed then) or adopts the existing one, and returns a `session_id`, what the project already holds, the kit (Docket's default versions, the project's notes version and its own copies) and the guide. Follow the guide step by step; it needs no installed files.
3. **Do it in one session, as one client.** Another agent's `onboard_project` on the same project is refused while yours is in progress. Your own reconnect gets the same session back. Subagents may read the repo, but you make the Docket calls.
4. **Fresh or existing is the guide's call, from the repo's signals:** any workflow material (a constitution, project `AGENTS.md` text, a workflow document, role skills, Spec Kit, templates, notes or process decisions) means existing. The kit is proposed, never applied: the notes as a proposal, the constitution and paragraph as planning documents.
5. **Nothing goes to Ready.** Everything stays in Inbox or Planning; `set_status` "ready" is refused until you finish. Don't dispatch workers on it: the owner reviews first.
6. **Finish with `finish_onboarding { session_id, summary, questions, kit }`,** then stop. In existing mode Docket creates the reconciliation ticket itself. The owner reviews it all from one card and approves the kit (notes, constitution, paragraph and mode), which readies any reconciliation ticket, then installs the agent files. Running it again later is safe: the guide matches what's already there.
