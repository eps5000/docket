import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const draft = await readFile(new URL('./dkt40-actiontime-v18.draft.md', import.meta.url), 'utf8');
const history = draft.indexOf('\n\n## Historical actual results and immutable limits');
if (history < 0) throw new Error('draft historical section missing');
let text = `# DKT-40 producer planning v18: fourth attempt PREP / NO START

This typed DKT-1 producer packet supersedes independently PREP-PASSed v17 SHA256 \`9677E6C935789AE45FAF7B61501E5F9915703256CA0B36072E57BA8B8079C665\` for future planning only. It cross-binds DKT-3's separate FULL executable route \`C:\\Users\\erics\\AppData\\Local\\Temp\\dkt40-executable-route-a7-v13.md\`, 34,697B SHA256 \`22997ADD1BA02621352D8399CB5BCF9EE892F2B603B82940C2B0D5992DB4FA83\`, independently **FULL PREP PASS** by \`ctx_6f35845e04e1\`; the immutable route holds exact executable commands, synthetic guard proofs and failure branches. This packet requires its **own independent exact-byte producer review** before any custody admission. Neither review issues quiet START, Phase A/B GO, host action, export acceptance or cleanup. DKT-3 \`ctx_2896a48866f5\` is the sole candidate Docker writer; DKT-1 owns Docket producer planning/custody only.` + draft.slice(history);

const custodyStart = text.indexOf('- DKT-41 is Done v27');
const custodyEnd = text.indexOf('\n\n## Fourth-attempt gates if separately admitted', custodyStart);
if (custodyStart < 0 || custodyEnd < 0) throw new Error('draft custody section missing');
const custody = `- DKT-41 is Done v27 after independent installed a7 PASS. DKT-40 remains Progress on **SAME self-parked** run \`run_01M8HJMPFY0BJ78RQ6VZA6FTB0\`. At21:00:55Z, after the due named21:00 wake, it was still parked but \`resume_ready=true\`; the relay notice was information-only and named historical exited/released \`ctx_5ca8fcfcf8ae\`, with no current-worker start/ACK or run resume. A narrow coordinator \`update_run_status\` WITHOUT \`run_id\` at21:02:15Z removed the cleared DKT-3 item dependency, kept the SAME claim/self-park and set a truthful coordinator-only \`waiting_on.until\` plus named DKT-3 wake \`22:00:00Z\`. Read-only \`/api/agents\` verified SAME run \`parked\`, \`resume_ready=false\`, \`coordinator_park=null\`, wake22:00; no replacement claim or worker direction. DKT-10 \`run_01M8FDM10JXDHBJMD0WXDWV5MW\` and DKT-35 \`run_01M8FV1RJW32485TSJ7YTRQ4WE\` remain Progress/parked/resume_ready=false with **due21:00 named wakes** and no approved real broker identity, billing lease or containment. DKT-1 producer explicitly holds no-write/no-wake/no-worker-direction custody for these due scopes through any separately authorized exact quiet RELEASE; their due wakes require fresh root all-scope hold and near-boundary recheck, not inherited ACK.
- DKT-1 remains Progress on SAME active producer run \`run_01M8HJMPE8B0S5ZPB2NMRNT2NS\`; heartbeat21:05:07Z renewed lease to \`22:05:07Z\`. DKT-3 remains SAME host-writer run \`run_01M8HKHGWXKYB753AFDEAV2A0N\`, lease \`22:04:09Z\` on read-only21:04:50Z roster. Activity projections can read Live/Reported/Stale between heartbeats; exact same runs and non-null leases must be rechecked at future action time. DKT-1 Epic stays Progress, not Done. A PREP-only possible quiet \`21:20:00Z–21:40:00Z\` would have E=effective START+30m (about21:50Z), before DKT-40 wake22:00, but no exact interval is selected or ACKed. If any effective START delay makes E reach a named wake/lease, STOP and re-plan. Fourth typed packet review, fresh DKT-3 host and root all-scope custody, exact interval-specific ACKs and separate START remain pending.`;
text = text.slice(0,custodyStart) + custody + text.slice(custodyEnd);

const verdictStart = text.indexOf('**DRAFT VERDICT: PREP / NO START.**');
if (verdictStart < 0) throw new Error('draft verdict missing');
text = text.slice(0,verdictStart) + '**Current verdict: PREP ONLY / NO START.** FULL executable v13 passed only PREP; this typed v18 needs its own independent exact-byte producer review, exact future quiet and all-scope ACKs, fresh host/backup gates, explicit Phase A START and separate Phase B GO, independent actual outcomes and explicit RELEASE. No new host/export action or Epic Done is authorized by this packet.\n';
if (/UNFROZEN|POST-21 CUSTODY PENDING|DRAFT VERDICT|wake21:00 retained/i.test(text)) throw new Error('stale draft marker remains');
const target = new URL('./dkt40-actiontime-v18.md', import.meta.url);
await writeFile(target, text, { encoding: 'utf8', flag: 'wx' });
const bytes = Buffer.from(text, 'utf8');
console.log(JSON.stringify({ path: target.pathname, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
