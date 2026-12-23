# docket-deploy

The staged deploy of Docket on its host (DKT-100, US1). One command backs up production, proves the new image on a dev copy of that backup, swaps production to the image by digest and reads back what runs. It replaces the scratchpad scripts (`deploy_latest_staged.py`, `make_deploy_live_staged.py`, `dev_stage.py`, `dev_docket.py`, `deploy_<sha>.py`, `post_deploy_watch.py`) and keeps every gate they applied.

Node 22, no dependencies, Windows and Linux. It runs on the host, never in the container (`tools/` is in `.dockerignore`). It needs `docker` (with Compose v2 and buildx) and an authenticated `gh` on the PATH.

## Read-only production-backup workflow report

`restore-copy.mjs` takes an **existing backup file path** and a locally built
candidate image. Obtain the newest verified archive by the host backup procedure;
copying it out of the running production container with `docker cp` is read-only.
Do not use `stage` for this report: it replaces `docket-dev`. Keep the copied
archive for independent review, then delete it when the ticket closes.

```powershell
docker build -f docker/Dockerfile -t docket:dkt-copy-review .
node tools/docket-deploy/restore-copy.mjs --backup C:\backup-source\verified-backup.tar.gz --image docket:dkt-copy-review --port 7430 --output C:\report-output\workflow-report.json
node tools/docket-deploy/restore-copy.mjs --backup C:\backup-source\verified-backup.tar.gz --image docket:dkt-copy-review --port 7430 --output C:\report-output\workflow-probes.json --probe true
```

Choose a free port at or above 7430. The script refuses a relative or missing
archive, a source path containing `docket`, `docket-dev` or their volume names,
an output path that aliases the archive or sits inside its source directory,
an occupied port, and any pre-existing disposable target identity. Put the
output in an existing directory separate from the backup. It creates
one fresh `dkt-copy-*` volume; offline copy and restore run with `--network none`
and the restore runs as uid 10001. The app binds only `127.0.0.1:<port>`.
It reports every stored/computed status disagreement, evaluation error, and
Ready-or-later epic check, then verifies the exact mounts and removes its
container and volume even on failure. It never mounts or changes the `docket`
or `docket-dev` containers or volumes. The output includes the archive SHA-256
and image reference so an independent reviewer can reproduce it.
The optional `--probe true` inserts one representative ordinary event for each
historical disagreement category inside a rolled-back transaction on the
disposable copy. It reports whether `applyTransitions` attempted a status move.
The one-time cut-over snapshot captures disagreements at startup without
changing their stored status; ordinary later events keep those statuses until
an explicit manual status decision. Clearing an owner's pin explicitly releases
the snapshot guard and lets the engine evaluate the item; Undo restores both.

```
node tools/docket-deploy/docket-deploy.mjs deploy [--sha <commit>] [--own-run <run_id>] [--config <file>]
node tools/docket-deploy/docket-deploy.mjs stage  [--sha <commit>] [--own-run <run_id>] [--leave-boxes] [--config <file>]
node tools/docket-deploy/docket-deploy.mjs check  [--sha <commit>] [--own-run <run_id>] [--config <file>]
node tools/docket-deploy/docket-deploy.mjs config [--config <file>] [--json]
node tools/docket-deploy/docket-deploy.mjs watch  [--seconds <n>] [--config <file>]
node tools/docket-deploy/docket-deploy.mjs releases [--report] [--config <file>]
```

## How the producer runs a staged deploy

For a Release that needs owner review, run `stage --sha <candidate commit>` after CI and image publication. It follows the same target, gate, pull, backup, restore into `docket-dev` and smoke stages as `deploy`, then exits 0 with `result: staged`, the commit, digest, backup and `http://127.0.0.1:7421`. Stage verifies that production uses an ordinary named Docker volume and that host scratch is outside its mountpoint. It runs the candidate image's backup CLI in a one-off container with that volume mounted read only. It writes the fresh verified archive to a host scratch folder, restores that archive into docket-dev, and removes the scratch folder. The restore runs as Docket's runtime user (uid 10001): a root one-off only copies the root-owned archive into the dev volume as 10001's, the restore runs with `--user 10001:10001`, and the `dev` stage holds before starting docket-dev if any path under its `/data` is not owned by `10001:10001` (DKT-150). Its backup mode skips migration, status updates, pruning and extra copies. Stage writes nothing to production: its container ID, image, compose files, backup folder and database rows stay unchanged. Stage never runs the production swap or readback. `stage` refuses a host configured with `devStage: skip`. Its dev container and volume are replaced, so coordinate use of docket-dev. Put the staged container, URL and version in the review packet's first step. Only after owner acceptance may the owner use Update or the producer run an authorized deploy.

`stage` skips the production parked-set, open-runs, live-part-leases and recent-agent-writes gates because it does not restart or write production. Its `gate:*` pass lines state this exception. It still checks free RAM, heavy processes, configured required containers and production readiness before each acting stage, even when `runsRule` is `live`; the restore and smoke stages check `docket-dev`. `deploy` and `check` retain every gate, including parked-set consistency, open runs, live part leases and recent agent writes, with their configured `runsRule` behavior.

Run it from any checkout of the repo (it reads the target commit through `gh api`, not from the checkout).

1. **Once per host:** copy `config.example.json` to `%LOCALAPPDATA%\docket-deploy\config.json` (Linux: `~/.config/docket-deploy/config.json`) and set `composeDir` to the folder that holds production's `compose.yaml` and `compose.override.yaml`. Check it with `docket-deploy config`.
2. **In a quiet window**, look first: `docket-deploy check`. It runs every gate and the compose preflight and changes nothing. Exit 0 means a deploy would start; read any hold below.
3. **Deploy:** `docket-deploy deploy`. With no `--sha` it deploys the head of `main` once `ci` and `image` are green for it. The stages run in this order, each printing one JSON line:
   - `target`, `ci`, `image`: the commit, its CI and its published digest (`sha-<short>` resolved to `sha256:…`);
   - `gate:start`, `preflight`: the gates, then compose must resolve only to the digest and mount the data volume and required mounts;
   - `gate:pull`, `pull`, `expect`: pull by digest and verify it, then read expected migration and tool counts from the pulled image's `/app/release.json`. An older image without that file uses the target commit's journal and tools snapshot. `check` uses those source counts as a preview without pulling;
   - `gate:backup`, `backup`: a verified `docket backup now`, every earlier backup still present;
   - `gate:dev`, `dev`: **the dev-copy stage**. The backup is restored into `docket-dev` (its own volume `docket-dev-data` and port 7421, no code mounts, no helpers) on the **same digest**, then smoked: migrations and tools as expected, items within 5 of production, bootstrap lists projects, `/` and `/healthz` answer 200, no error-level log lines, no restarts. Only the dev container and dev volume are replaced. Before that, it refuses while the current dev copy has cloud boxes of its own instance that its runner hasn't reported deleted, naming each: staging gives dev a new instance id, so they would be left with no owner (DKT-750). Let dev's runner delete them or delete them at the provider; `--leave-boxes` stages anyway. `deploy` (the owner's Update) never holds for them. Whenever boxes are left, a `warn` line names each as left running with no owner, to delete in the provider's console. **What dev sees of production's boxes (DKT-789):** the backup brings production's box rows, named with production's instance. Dev keeps them as they are: they hold no box slot, add nothing to the weekly cloud estimate or a worker's cost, and show no left-behind line or Problem; their workers show in dev's history without box hours. Dev never clears or deletes them, and its runner never touches production's boxes. Since DKT-793, dev's Workers names those not reported deleted under **Cloud boxes of another Docket**: on docket-dev they are production's boxes, which production looks after, so there is nothing to do there. On production the same list means a restore lost its id: **keep `/data/secrets/instance-id` with every restore** (no backup holds it; copy it from the old volume or its backup into a new volume before the first start), or the boxes the old volume's Docket left open become another instance's, which this Docket never checks or deletes. If it fails, production is untouched;
   - `gate:swap`, `swap`: a compose pin by digest with `pull_policy: never`, then `compose up -d --no-build`;
   - `readback`: ready within 90 s, the running image is the digest, tools, required tools and migrations as expected, running with 0 restarts, the parked runs unchanged, no run newly ended with `service_restart`, the override file byte-identical;
   - `result`: `deployed`, `nothing`, `held`, `rolled_back` or `rollback_failed`, with the exit code, commit, digest, backup name and time, dev stage outcome and previous image.
4. **Then watch:** `docket-deploy watch` samples `/healthz` every 0.5 s for 3 minutes and prints samples, failures, p50 and max, then times `/`, `/api/bootstrap` and `/api/workspaces` and counts runs. Exit 0 healthy, 1 not.

**Tool discovery during smoke and recovery (DKT-816)**

The image's `release.json` keeps `tools` as the full count. New images add two exact name arrays. Separate MCP sessions list `ordinary_tools` as `docket-deploy` and `relay_tools` as `docket-relay`. Only the relay lists `record_question_relay_discard`. Both lists must be complete and unique. Missing required tools, changed names, incomplete manifests and failed sessions hold the operation.

If both arrays are absent, the host reads `server/tests/contract/__snapshots__/tools-list.json` at the image commit. The legacy views are equal except at `4e5c98c8c050d69129a0d529ee84eed20d64c053`, where ordinary discovery omits discard. The host needs GitHub access and an exact commit for this fallback. Before swap it verifies the previous image, records both lists and saves the full count in `previous_tools`. Immediate rollback and updater restart check those same names. Count-only recovery points need the previous image's manifest or revision and matching source evidence.

**Deploying from your own claimed run:** pass `--own-run <run_id>` (the `run_…` ID `claim_lead` gave you). The census then ignores that one run, its part leases and its own writes; every other open run still holds. The readback proves the run survived the restart (still open, needing input or parked); if it didn't, the readback fails.

**A busy project:** with `"runsRule": "live"` (the owner-approved variant of 2026-11-24) open and parked runs, leases, agent writes and heavy processes don't hold. CI, the digest, containers, free RAM, `/readyz`, the backup, the dev stage, migrations, tools and "no run ended by the restart" still do.

**Skipping the dev stage** is a host setting only (owner decision on DKT-100): `"devStage": "skip"`. The `config` and `dev` lines say so, and the result line records `dev_stage: "skipped (host setting devStage=skip)"`. There is no command-line switch for it.

## Serving owner-requested updates

Run `node tools/docket-deploy/docket-deploy.mjs serve --config <host-config.json>` on the host. It checks releases at startup and at most hourly, reports updater presence, then polls Docket's configured `url` for a request from the owner's browser. `serve` processes one request at a time; `docket-deploy stop --config <host-config.json>` asks it to stop cooperatively after the current operation. DKT-107 installs the host service; `serve` itself does not install one. It never updates `docket-sync`, `docket-relay`, or the updater executable.

The default **Update when quiet** waits up to `quietWaitMinutes` (30) for zero open runs; parked runs do not block. If the wait expires, it reports held without changing production. **Update now** explicitly runs with open runs while still checking the parked set. Neither choice asks an agent to park. The dev copy remains required unless the host config records `"devStage": "skip"`.

The updater rechecks the exact published version, commit ancestry, minimum updater version and image digest before invoking the same staged deploy as the manual command. It reports each stage as it starts and ends. Its atomic `stateDir/updater-state.json` journal records the attempt and pre-swap restore point before production changes. After a restart, it replays the journal to whichever Docket database is running; if the updater stopped during the swap, it restores the previous image and pre-swap backup, then reports one rolled-back outcome. A failed recovery reports `rollback_failed` with the restore point and recovery steps. Keep the state file and backup until the result is visible in Settings → Updates.

## Install the host updater

The updater runs **on the Docker host**, never inside the Docket container. Give the
container no Docker socket or host command mount. The updater executable is copied
once and **does not self-update**; install a newer updater from a reviewed checkout
when a release requires it. Node 22, Docker with Compose v2 and buildx, and an
authenticated `gh` must be available to the service account. Put the host config at
`%LOCALAPPDATA%\docket-deploy\config.json` on Windows, or pass its absolute path.
On Linux, use `/etc/docket-updater/config.json` or pass its absolute path. Set
`composeDir`, `url` and, for isolated targets, `container`, `volume`, `devContainer`,
`devVolume`, `devPort`, `expectedContainers` and `requiredMounts`.
The `url` may be a non-default loopback address; a remote address requires HTTPS.
Install copies the source config into its owned directory and sets `stateDir` to
an owned `state` subdirectory. Keep the source config private to the service
account too. The updater writes its stop request and journal to the installed
state directory. Repeating Install with identical settings and matching app files
changes nothing. On Windows, a changed app file is refreshed even if settings
are identical; changing settings replaces the owned copy.

**Windows, per-user Scheduled Task.** From a checkout, run in a normal (non-admin)
PowerShell session:

```powershell
$manage = '.\tools\docket-deploy\manage.ps1'
& $manage -Action Install
& $manage -Action Start
& $manage -Action Verify -Expect Running
& $manage -Action Stop
& $manage -Action Disable
& $manage -Action Verify -Expect Disabled
& $manage -Action Remove
```

Install copies the executable to `%LOCALAPPDATA%\docket-updater\app`, the config
to `%LOCALAPPDATA%\docket-updater\config.json`, and registers
`Docket Updater` at **this user's logon**, with a limited principal and five
one-minute restart attempts on failure. A first Install proves registration
without starting the task; refreshing app files restarts it if it was running.
Verify compares every installed app file with this checkout by SHA-256 and fails
on a missing or changed file. On Windows build 17763 or newer the
action uses `conhost.exe --headless powershell.exe ... launch.ps1`, preventing a
Windows Terminal window from stealing focus. Older builds keep the hidden
PowerShell action; a newer build without `conhost.exe` fails before stopping or
copying anything. Reinstall replaces a legacy action even if config is unchanged.
Inspect the action with `(Get-ScheduledTask -TaskName 'Docket Updater').Actions`.
The task action stores the owned config
path. The Windows log is `%LOCALAPPDATA%\docket-updater\updater.log` (one 10 MiB
rotation to `.1`). `Stop` asks `docket-deploy stop`, waits for its lock and task to
exit, and never kills a process. `Remove` unregisters the task and removes its
owned executable, config and state. It keeps `updater.log` and `.1` for diagnosis,
and never deletes the source config. An ownership marker guards repeat installs,
updates and removal. For an isolated proof, pass `-TaskName` and `-Root` to every
action; `-Config` selects the source config for Install. Never use the production
name for a proof.

**Linux, systemd.** Create a dedicated service user in the `docker` group, grant it
read access to the host config, and run from a
checkout:

```bash
sudo bash tools/docket-deploy/linux/install.sh install --user docket-updater
sudo bash tools/docket-deploy/linux/install.sh status
sudo bash tools/docket-deploy/linux/install.sh stop
sudo bash tools/docket-deploy/linux/install.sh start
sudo bash tools/docket-deploy/linux/install.sh remove
```

The installer copies the tool and config to `/opt/docket-updater`, creates its
owned state there, writes
`/etc/systemd/system/docket-updater.service`, enables it for boot and starts it.
The unit restarts on failure and logs to the journal (`journalctl -u docket-updater`).
`systemctl stop` runs the updater's own stop command and waits up to 180 seconds;
systemd uses the updater's handled SIGTERM if that command times out, and never
sends SIGKILL. Pass the same `--config`, `--app` and `--name`
values to each install or remove action when using an isolated target. Removal
deletes the owned config and state; it retains the source config and systemd
journal. An ownership marker prevents the installer from replacing or removing an
unrelated unit or app directory. The service user needs
Docker access on the **host**, including access to its Docker socket, and the Docket
container must never receive that socket.

Set `url` to the Docket address; local trust needs no credential. Set `updaterCredential` to an optional bearer credential when that mode is available (DKT-21). Remote addresses require HTTPS. `docket-deploy config` masks this setting, including with `--json`. Keep the host config private.

## Checking releases

`docket-deploy releases --report` runs on the host. It reads the running container's `/app/release.json`, lists published GitHub Releases, reads each eligible release's `release.json` asset and compares its digest with the GHCR version tag. It offers only higher semver versions whose release commit is the running commit or a descendant according to GitHub's compare API. The offers include notes links and are newest first; at most 20 are sent to Docket. `includePrereleases` defaults to `false`; set it to `true` in the proof target's host config to include `-rc.N` releases.

`--report` posts the offers and check time to the configured Docket URL. If GitHub, GHCR or the running manifest cannot be checked, it sends an empty list with a timed error code and exits 2. If Docket cannot receive the report, it exits 2 and says so. Without `--report`, the result is printed but Docket is not changed. The updater's later request handler calls `verifyRequestedRelease` again at action time; unpublished, older, unrelated-commit, prerelease-disabled and digest-mismatched versions are refused with distinct codes. A protected-mode host credential is available after DKT-21.

## Exit codes

| Code | Meaning                                                                                                                                                                                                                                               |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Deployed and read back (`check`: would deploy)                                                                                                                                                                                                        |
| 10   | Nothing to do: CI still running, the image not published yet, or production already runs the digest. Try again later                                                                                                                                 |
| 2    | Held: a gate was red or unreadable before the swap; production is unchanged |
| 3    | Swap or readback failed; the previous image and pre-swap backup were restored and verified |
| 4    | Rollback failed; stop and follow `recovery_steps` in the result line. Every backup remains in place |

## What each hold means

Every hold names its stage. A `gate:<stage>` hold is one of the gates re-read before that stage; **a gate that can't be read is a red gate** (`gate could not be read: …`).

| Stage                 | Detail                                                                 | Meaning and what to do                                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`              | `unknown setting …`, `… must be …`, `devVolume must differ from volume` | The config file is wrong; fix it (`docket-deploy config` shows each error)                                                                                            |
| `config`              | `composeDir is not set`                                                | Set it in the host config                                                                                                                                             |
| `target`              | `… exited 1: …`                                                        | `gh` couldn't resolve the commit: not signed in, offline, or a bad `--sha`                                                                                            |
| `ci`                  | `CI failed for …`                                                      | `ci` or `image` failed on the commit. Don't deploy it                                                                                                                 |
| `expect`              | `could not read the tool count …`, journal errors                      | The expected migration or tool count can't be read from the commit, so the readback would have nothing to check against. Fix the reader before deploying             |
| `gate:*`              | `containers missing: …`                                                | A container in `expectedContainers` isn't running                                                                                                                     |
| `gate:*`              | `free RAM X GiB is below 1.5 GiB`                                      | Not enough memory for the dev copy and the swap. Free memory or wait                                                                                                  |
| `gate:*`              | `heavy processes running: …`                                           | A build or headless browser from `heavyProcesses` is running. Let it finish                                                                                           |
| `gate:*`              | `open runs …`                                                          | Agents are working (rule `quiet`). Wait for a quiet window, pass `--own-run` if one is yours, or use rule `live` where the owner allows                               |
| `gate:start`          | `parked set is not one lead per item`                                  | The parked runs are inconsistent; look before restarting Docket                                                                                                       |
| `gate:*`              | `parked set changed`, `parked run IDs changed`, `… versions changed`   | A parked run moved during the deploy: someone is working. Rerun when quiet                                                                                           |
| `gate:*`              | `live part leases …`, `agent writes in the last window`                | Work is happening right now (window `agentWriteWindowS`, 30 s). Wait                                                                                                  |
| `gate:*`              | `readyz is not ready`                                                  | Production isn't healthy before the deploy; fix that first                                                                                                            |
| `gate:*`              | `own run … not found`, `own run … is ended`                            | The `--own-run` ID isn't a live run in this Docket                                                                                                                    |
| `preflight`           | `compose does not resolve only to the digest`, `… does not mount …`    | The compose files plus the pin don't give exactly the pinned image with `docket-data:/data` and `requiredMounts`. Check the override                                  |
| `preflight`           | `ENOENT` on the override                                               | `overrideFile` doesn't exist; set it to `""` if there is none                                                                                                         |
| `pull`                | `pull failed`, `pulled digest mismatch`                                | GHCR unreachable or a partial download. Nothing changed; rerun                                                                                                        |
| `backup`              | `backup failed`, `receipt not clean`, `earlier backups no longer present` | No verified backup, so no change. Check disk space and `/data/backups/status.json`                                                                                    |
| `dev`                 | `dev migrations …`, `dev tools …`, `dev items …`, `errors in the dev log`, `dev restarted …`, `dev copy not ready` | The candidate failed on the copy of production's data. **Production is untouched.** Investigate on `docket-dev` (it stays up on its port) |

### When the readback fails

A `fail` at `swap` or `readback` starts rollback without a prompt or retry of the candidate. Before the swap, the tool records the previous image ID, its immutable repository digest and the previous migration and tool counts. It stops the candidate container, runs `docket restore` offline on the previous image against the same data volume, pins that digest and starts it. The rollback readback checks `/readyz`, the digest, migrations, tools, required tools, restart count, runs and the unchanged override file.

Exit 3 reports the failing check, the pre-swap backup name and completion time (`restore_point`), and the window of writes that may be lost since that backup. The owner accepted this data window (about two minutes). Exit 4 reports the first failed rollback stage (`pin`, `stop`, `restore`, `start` or `verify`) and exact `recovery_steps` using the previous digest and backup. Keep every backup until recovery is complete.

After stopping the candidate, rollback confirms that no running container still mounts the data volume. A hard stop can leave a fresh `server.lock`; rollback waits for it to clear or age past the server's 60-second lock lifetime, with a 10-second bound margin, before restoring. If the lock stays fresh or another container still uses the volume, rollback reports `rollback_failed` with the reason and leaves the images and backup in place for recovery.

## Settings

`docket-deploy config` prints each effective value and its source (`default` or the file). Keys starting with `$` are ignored; any other unknown key is an error. `--config <file>` or `DOCKET_DEPLOY_CONFIG` picks another file (the proof target uses its own).

| Setting              | Default                                                                                      | What it controls                                                         |
| -------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `composeDir`         | (none; required)                                                                             | Folder with production's compose files                                   |
| `composeFiles`       | `["compose.yaml", "compose.override.yaml"]`                                                  | Files passed to compose, before the pin                                  |
| `overrideFile`       | `compose.override.yaml`                                                                      | File that must be byte-identical after the swap (`""`: none)             |
| `service`            | `docket`                                                                                     | Compose service name                                                     |
| `container`          | `docket`                                                                                     | Production container                                                     |
| `volume`             | `docket-data`                                                                                | Volume that must be mounted at `/data`                                   |
| `url`                | `http://127.0.0.1:7420`                                                                      | Production's address (readyz, MCP, health)                               |
| `expectedContainers` | `["docket"]`                                                                                 | Containers that must be running                                          |
| `requiredMounts`     | `["/host-code"]`                                                                             | Mount targets compose must keep                                          |
| `imageRepo`          | `ghcr.io/eps5000/docket`                                                                     | Image repository (`:sha-<short>` tags)                                   |
| `githubRepo`         | `eps5000/docket`                                                                             | Repository for CI and the expected counts                                |
| `branch`             | `main`                                                                                       | Branch deployed when `--sha` is absent                                   |
| `includePrereleases` | `false`                                                                                      | Include published `-rc.N` releases in release checks                     |
| `devStage`           | `required`                                                                                   | `skip` skips the dev copy (recorded in the result)                       |
| `devContainer`       | `docket-dev`                                                                                 | Dev copy container (must differ from `container`)                        |
| `devVolume`          | `docket-dev-data`                                                                            | Dev copy volume (must differ from `volume`)                              |
| `devPort`            | `7421`                                                                                       | Dev copy port on loopback                                                |
| `devEnv`             | `{}`                                                                                         | Extra environment for the dev copy, such as `TZ`                         |
| `minFreeRamGiB`      | `1.5`                                                                                        | Free-RAM gate (owner-approved value)                                     |
| `heavyProcesses`     | Windows: `dotnet`, `MSBuild`, `VBCSCompiler`, `chrome-headless-shell`, `chrome --headless`; Linux: none | Processes that hold; `name args` also needs the argument in the command line |
| `runsRule`           | `quiet`                                                                                      | `quiet` or `live` (see above)                                            |
| `quietWaitMinutes`   | `30`                                                                                         | For the updater's "when quiet" wait (DKT-106); unused by `deploy`        |
| `agentWriteWindowS`  | `30`                                                                                         | Agent writes this recent hold (rule `quiet`)                             |
| `readyTimeoutS`      | `90`                                                                                         | Readback ready timeout                                                   |
| `devReadyTimeoutS`   | `120`                                                                                        | Dev copy ready timeout                                                   |
| `itemsTolerance`     | `5`                                                                                          | Dev items may be at most this far below production                       |
| `requiredTools`      | `["get_digest", "propose_resolution"]`                                                       | Tools the readback requires by name                                      |
| `watchSeconds`       | `180`                                                                                        | `watch` duration                                                         |
| `stateDir`           | `%LOCALAPPDATA%\docket-deploy` or `~/.config/docket-deploy`                                   | Pin files and the temporary backup copy                                  |

## Proving changes to this tool

Unit tests (`server/tests/unit/docket-deploy.test.ts`) run every stage against a fake Docker, GitHub and Docket. Real-host proofs use a disposable target, never `docket` or `docket-dev`: `docket-proof` on port 7431 with volume `docket-proof-data` (seeded from a copy of a backup), and its dev copy `docket-proof-dev` on 7432, set by a proof config file (`container`, `service`, `volume`, `url`, `expectedContainers`, `requiredMounts: []`, `devContainer`, `devVolume`, `devPort`, `composeDir`, `stateDir`).
