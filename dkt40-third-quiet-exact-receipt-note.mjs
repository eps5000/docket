import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Client } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StreamableHTTPClientTransport } from 'file:///C:/Users/erics/orca/workspaces/task-lite/dkt-19-needs-you/server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
const path = 'C:/Users/erics/AppData/Local/Temp/dkt40-third-quiet-actual-20261128.md';
const content = await readFile(path);
const sha = createHash('sha256').update(content).digest('hex').toUpperCase();
if (content.length !== 5794 || sha !== '3CA90684AFE2EE8BC937D30EEB95DD0D6B9AEB6DCA23599344B3584DDC68A4DC') throw new Error('Third-quiet actual receipt bytes changed');
const client = new Client({ name: 'codex-dkt1-producer', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7420/mcp')));
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent ?? response;
  if (response.isError || result.code) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const item = (await call('get_item', { id: 'DKT-40', view: 'full' })).item;
  const run = item.runs?.find(x => x.run_id === 'run_01M8HJMPFY0BJ78RQ6VZA6FTB0');
  if (item.status !== 'progress' || item.lead?.run_id !== run?.run_id || run?.run_state !== 'parked' || run.parked?.resume_ready !== false || run.parked?.waiting_on?.wake?.due_at !== '2026-11-28T21:00:00Z') throw new Error('DKT-40 exact parked claim changed');
  const note = await call('add_note', { id: 'DKT-40', text: `DKT-3 froze third-quiet ACTUAL receipt C:\\Users\\erics\\AppData\\Local\\Temp\\dkt40-third-quiet-actual-20261128.md, 5,794B SHA256 ${sha}; DKT-1 producer read and locally rehashed exact bytes after explicit RELEASE20:34:02Z. Critical operator deviation: mandatory stable prebackup checksums were NOT captured before the ONE successful a7 backup; no retry or fabricated prebaseline. Protected D archive7,745,159B SHA C74BEC40F2F768217919FCFA54655794D271642588DAFC4929E395AFD6FA8A53, count77->78/no prune. Root's limited D-only GO used reviewed three-file DB/WAL/SHM metadata SHA DE68EC7C53E36E406639D883D4E9348BA1BFB4DB1600756A0AD9410F6434E2A0, NOT SecretStore equality; isolated a7 D restore once matched postbackup live aggregates and independent ACTUAL D-only recovery/privacy/writer PASS ctx_2a75db848f2b. Same original Relay/Sync recovered healthy; E NEVER CREATED, Phase B SKIPPED, f778 NEVER STARTED/no archive. A/C/B/D assets retained, DKT40 same Progress/self-parked run/wake21:00Z. Next FULL route must durably capture and machine-validate prebackup stable checksums BEFORE one backup or fail closed; new typed packet/review, custody and separate quiet/Phase A/B GO required. No host action or export acceptance by this producer.` });
  console.log(JSON.stringify({ checked_at: new Date().toISOString(), sha256: sha, bytes: content.length, note_cursor: note.event?.cursor }));
} finally { await client.close(); }
