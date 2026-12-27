# DKT-833 HIGH — disputed drive paths charge the parent

Stop for owner review. Remote eps5000/dkt-833-round4 matched d7da479621a0693bf31d58802b17c1186175e44d before review and after reproduction. Synthetic input only.

Copy drive.test.ts to server/tests/integration at that revision. Run TMPDIR=/workspaces/tmp pnpm --dir server exec vitest run tests/integration/drive.test.ts. The two final assertions fail. drive.jsonl shows actual delivery passed through server attribute with both tickets live and no run windows.

The registered parent is c:/fr-456. The turn cwd is c:/fr-456/fr-123/src. Both local rows have the same instance, branch owner/fr-123-fix and worktree ID ending ::c:/fr-456/fr-123. Their path fields say c:/one/fr-123 and c:/two/fr-123. Neither equals the embedded root. In both orders FR-456 gets a ticket record, outside count zero, complete true. A coherent child alone charges FR-123. One mismatch alone stays anonymous and incomplete. One coherent and one mismatched claim stay anonymous and complete.

The widening is unsafe. At 7b08b05d the first mismatch rejects the page and descendants cannot place. At head usage-outside.mjs lines 80–89 and 144–152 tolerate both mismatches because the paths disagree. Only the two raw paths enter blocked. The disputed ID's embedded child is under neither. Lines 271–283 authorize the registered parent. This is a constructed malformed reply, with no claim of actual production occurrence. Review stopped at this HIGH.

## Earlier evidence replay

Node 22.23.5, frozen install and shared build passed. Replayed every mjs from 77a29752 review4, 42ed6de6 review6 and 23d2f1c7 review-m12 at head. Replayed review-m12 against git archive a9848e61 tools/docket-sync shared. Named text files show observations before assertion stacks. To regenerate matrix.csv, restore review-m12 from 23d2f1c7 and capture SAVE_ROWS=1 node review-m12/axes.mjs stdout for main and head into review-final/base-axes.mjs.txt and review-final/review-m12-axes.mjs.txt respectively, then run python review-final/compare.py. Raw ROW lines omitted here as duplicated by CSV.

- All 2,340 main observations matched the archived baseline. CSV flags all 1,183 differences from main and all three from 7b08b05d. Contradictory branches, reversed branches and contradiction without omissions changed from c:/elsewhere/fr-123 to anonymous, outside 0 to 1, still complete and unambiguous.
- No nested or page changes from 7b08b05d. Hosts changed only same ID across hosts, now anonymous and complete. Distinct IDs still place. M2 changed six POSIX/UNC contradictions across hostless, SSH and paired from complete to incomplete with ambiguity. All twelve valid controls and remaining extra checks passed. All review-m12 scripts and both review4 scripts passed.
- Original review6 axes exits 1 solely on those three disputes expecting incomplete. Original hosts exits 1 on mixed paired and local expecting placement. Original conflict.test.ts run in server/tests/integration fails only the two obsolete incomplete assertions at line 95. Both orders produced no assignments, one outside total and complete coverage per ruling. Other review6 scripts passed.
- pnpm --filter @docket/server test dkt833 dkt820 dkt590 docket-sync orca-presence runner dkt587-usage-reader b63-usage-collector passed 411 tests in 16 files including expanded 20,736-case enumeration.
