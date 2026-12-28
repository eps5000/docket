import { STATUS_CODES, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { APP_NAME } from '@docket/shared';
import { createApp } from './app.js';
import { describeSeed, isDatabaseEmpty, loadSampleSeed } from './db/seed/loader.js';
import { readContext } from './domain/contracts.js';
import {
  compactAuditDetail,
  isAuditCutoverBlocked,
  readAuditMarker,
  setAuditCutoverBlocked,
} from './domain/audit-evidence-lifecycle.js';
import { SYSTEM_ACTOR } from './domain/write.js';
import {
  holdServerLock,
  runBackup,
  sha256File,
  startBackupJob,
  verifyIsolatedRestore,
} from './jobs/backup.js';
import { join } from 'node:path';
import { syncBundledFiles } from './jobs/bundled.js';
import { startupHousekeeping } from './jobs/startup.js';
import { startUsageSlots } from './jobs/usage-slots.js';
import { startWorkflowReconciler } from './jobs/workflow-reconcile.js';
import {
  classifyLegacyOverlapsOnce,
  restartSweep,
  startDriftCheck,
  startRadar,
  startRunActivity,
  startSweeper,
  type Sweeper,
} from './jobs/sweeper.js';
import { createRuntime } from './runtime.js';
import { APP_VERSION } from './version.js';

const here = dirname(fileURLToPath(import.meta.url));

// The image and the workspace share one layout: server/dist/ next to web/dist/.
const webRoot = resolve(here, '../../web/dist');

// Never log secrets: no token, key, cookie or Authorization header is printed here.
const runtime = createRuntime({ dataDir: '/data', env: process.env });
const { config } = runtime;

// Service start (BUILD_SPEC §5.3; decision 41): runs still open from before stay open, and
// each lead's lease runs at least DOCKET_RESTART_GRACE_MINUTES from now.
const { kept, ended, unparked } = restartSweep(runtime);
if (unparked.length > 0) {
  console.log(`Service restarted: ${unparked.length} coordinator park(s) ran out while down.`);
}
if (kept.length > 0) {
  console.log(`Service restarted: kept ${kept.length} open run(s); their agents can continue.`);
}
if (ended.length > 0) {
  console.log(`Service restarted: ${ended.length} child run(s) missed their deadline and ended.`);
}

if (config.seed === 'sample') {
  if (isDatabaseEmpty(runtime.db)) {
    const summary = loadSampleSeed(runtime.db, {
      now: new Date(),
      docsDir: config.paths.docs,
      stress: config.seedStress,
    });
    console.log(`Loaded the sample seed: ${describeSeed(summary)}`);
  } else {
    console.log('DOCKET_SEED=sample ignored: the database already has data.');
  }
}

// The agent files shipped in the image (BUILD_SPEC §5.17): a new bundled version for
// each file whose content changed. Owner edits are never overwritten.
const { added } = syncBundledFiles(runtime);
if (added.length > 0) console.log(`Loaded bundled agent files: ${added.join(', ')}.`);

// Before the first audit ingest can create a cutover marker, retain and rehearse
// a verified pre-change backup. A failure holds the cutover while service continues.
let auditMarkerPresent = false;
try {
  auditMarkerPresent = readAuditMarker(runtime.db.sqlite) !== null;
} catch {
  // A damaged marker disables retention, but must not stop new observations.
  runtime.log('Orca audit lifecycle marker is invalid; retention is disabled.');
  auditMarkerPresent = true;
}
if (!auditMarkerPresent) {
  setAuditCutoverBlocked(runtime.db.sqlite, true);
  try {
    const preCutover = await runBackup({
      config,
      sqlite: runtime.db.sqlite,
      clock: runtime.clock,
      log: runtime.log,
    });
    const proof = await verifyIsolatedRestore(config, preCutover.archive_path);
    setAuditCutoverBlocked(runtime.db.sqlite, false);
    runtime.log(
      `Orca audit pre-cutover backup and isolated restore verified: archive sha256 ${proof.archive_sha256}.`,
    );
  } catch (error) {
    runtime.log(`Orca audit cutover held: ${(error as Error).message}`);
  }
}

// `docket restore` refuses while this lock is fresh (BUILD_SPEC §5.13).
const lock = holdServerLock(config);

// Housekeeping (BUILD_SPEC §5.10, §5.12): uploads interrupted by the restart, and
// the documents of deleted projects whose removal failed after the commit.
const { staged, removed, switches, reconciliations } = await startupHousekeeping(runtime);
if (staged > 0) console.log(`Removed ${staged} unfinished upload(s) from docs/.staging.`);
if (removed.length > 0) {
  console.log(`Removed the documents of deleted project(s): ${removed.join(', ')}.`);
}
// DKT-60 FR-102: notes without a Switches block get one proposal adding it, once per project.
if (switches.length > 0) {
  console.log(
    `Proposed a Switches block for the Workflow notes of ${switches.join(', ')}: review it in Agent files.`,
  );
}
// DKT-60 FR-205: notes not based on Docket's default get a reconciliation ticket, once per project.
if (reconciliations.length > 0) {
  console.log(
    `Created reconciliation ticket(s) ${reconciliations.join(', ')} in Planning: review them on Needs you.`,
  );
}

const app = createApp(runtime, { webRoot });
// The nightly backup at DOCKET_BACKUP_AT (BUILD_SPEC §5.13).
const backups = startBackupJob({
  config,
  log: runtime.log,
  backup: async () => {
    const saved = await runtime.services.backup.runNow(
      readContext(runtime.db, SYSTEM_ACTOR, runtime.clock()),
    );
    try {
      const marker = readAuditMarker(runtime.db.sqlite);
      if (!marker) {
        if (isAuditCutoverBlocked(runtime.db.sqlite)) {
          const proof = await verifyIsolatedRestore(config, saved.archive_path);
          setAuditCutoverBlocked(runtime.db.sqlite, false);
          runtime.log(
            `Orca audit cutover released after nightly backup and isolated restore: archive sha256 ${proof.archive_sha256}.`,
          );
        }
        return saved;
      }
      const proof = await verifyIsolatedRestore(config, saved.archive_path);
      const result = compactAuditDetail(runtime.db.sqlite, runtime.clock(), {
        archiveChecksums: proof.checksums,
        fileSha: (path) => sha256File(join(config.paths.docs, path)),
      });
      runtime.log(
        `Orca audit retention verified: archive sha256 ${proof.archive_sha256}; pre-pass items ${proof.checksums.items.count}/${proof.checksums.items.sha256}, events ${proof.checksums.events.count}/${proof.checksums.events.sha256}, documents ${proof.checksums.documents.count}/${proof.checksums.documents.sha256}; cutover ${marker.cutover_seq}; candidates ${result.candidate_first_seq ?? '-'}..${result.candidate_last_seq ?? '-'}; deleted ${result.deleted}; anchors ${result.anchors}; watermark ${result.pruned_through_seq}.`,
      );
    } catch (error) {
      runtime.log(`Orca audit retention skipped after good backup: ${(error as Error).message}`);
    }
    return saved;
  },
});
// Lease expiry and the 60 s pings to sessions of open runs (BUILD_SPEC §5.3, §5.4).
// Decision 39: overlaps from before it get the new rule once.
classifyLegacyOverlapsOnce(runtime);
const workflowReconciler = startWorkflowReconciler(runtime);
const usageSlots = startUsageSlots(runtime);
const sweeper = startSweeper(runtime);
// The push folder's drift check, at startup and every DOCKET_DRIFT_CHECK_INTERVAL (decision 30).
const driftCheck = startDriftCheck(runtime);
// B52: the jobs that read git start once the listener is up, each after its own delay.
let radar: Sweeper | null = null;
let runActivity: Sweeper | null = null;
let stopping = false;

const server = serve({ fetch: app.fetch, hostname: '0.0.0.0', port: config.port }, (info) => {
  console.log(`${APP_NAME} ${APP_VERSION} listening on 0.0.0.0:${info.port}`);
  console.log('Owner key: run `docket owner-key` in the container to print it.');
  if (stopping) return;
  // The conflict radar, every 15 minutes for projects with a repository (decision 36).
  radar = startRadar(runtime);
  // Decision 42: newer activity on parked and silent runs, every two minutes.
  runActivity = startRunActivity(runtime);
});

// Header overflow happens before Hono. Never log the parser error: rawPacket
// can contain cookies and credentials. A clientError listener takes over Node's
// default response, including its guard against interleaving an active response.
server.on(
  'clientError',
  (error: NodeJS.ErrnoException, socket: Socket & { _httpMessage?: ServerResponse }) => {
    let status = 400;
    switch (error.code) {
      case 'HPE_HEADER_OVERFLOW':
        status = 431;
        console.warn(
          '431 Request Header Fields Too Large. Reload Docket to prune stale cookies. If the page also fails, clear Docket cookies for this host manually.',
        );
        break;
      case 'HPE_CHUNK_EXTENSIONS_OVERFLOW':
        status = 413;
        break;
      case 'ERR_HTTP_REQUEST_TIMEOUT':
        status = 408;
        break;
    }
    if (!socket.writable || socket.writableEnded || socket._httpMessage?.headersSent) {
      socket.destroy();
      return;
    }
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
    socket.destroySoon();
  },
);

// Docker sends SIGTERM on stop; close the listener so the container stops promptly.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    stopping = true;
    workflowReconciler.stop();
    usageSlots.stop();
    void sweeper.stop();
    void driftCheck.stop();
    backups.stop();
    // B52: in-flight git ends before the database closes and the lock is released.
    void Promise.allSettled([radar?.stop(), runActivity?.stop()])
      .then(() => runtime.close())
      .finally(() => {
        lock.stop();
        server.close(() => process.exit(0));
      });
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
