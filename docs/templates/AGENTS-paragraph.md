<!--
Docket project paragraph 1.0 (agent file template:agents-paragraph; DKT-56 onboarding modes §2.5).
Onboarding fills in the `<…>` parts from the repo, and the kit install writes the result once into
AGENTS.md / CLAUDE.md, above the Docket section and outside its markers. After that it is the
project's own text, edited in the repo. What the repo can't answer stays a visible `<fill in>`.
This comment isn't written.
-->

**`<Project>`**: `<one line: what it is and who it serves>`. Before shaping or building, read this project's Workflow notes (they come with every item in Docket's `get_context`) and its [constitution](`<path>`). `<Standards: link each coding, UI or architecture document that exists.>` Roles are in the Workflow notes: one producer per epic, who doesn't implement; one implementer per ticket, through deploy; read-only verifiers who report to the implementer. Docket owns work status and decisions; the repo owns code, standards and architecture; GitHub owns diffs, checks and deploys. To change how work runs, propose it (`propose_agent_file_change`); the owner approves.
