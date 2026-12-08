# DKT-40 installed current export: two-phase PREP v4 / NO-GO

Source PR #246 merged main 8f3ad6f9f3a57c505b5a6f28a9abf984f53a2d07; resulting-main CI 46115500614 and image 46115500639 passed. Immutable image index: ghcr.io/eps5000/docket@sha256:f7789a7f54b6e3934f16326fee75cc62271dc8dd931cee278889567b8ee16020 (linux/amd64 manifest sha256:03070fc7bfccb42335ac0a1b9bdcbf267fad1badc6896d06ba563b5da5267456). This replaces v2's two-mount sketch and v3's contradictory backup-before-resource wording. It is not a GO.

## Hard preflight

- DKT-32 installed Orca audit currently reports audit_overflow (128/more=true). STOP until the DKT-3 capacity child is source-delivered, installed, independently healthy and a fresh complete 0-more audit is observed. No quiet START, backup, image pull or container from this packet while overflow persists.
- Identify one named Docker writer; re-census every active Docket run, retained Orca terminal, Docket Sync and Docket Relay. Obtain actual future-START no-write/no-wake ACKs for each custodian, including DKT-1, DKT-40 and DKT-41. Review exact pause and restart of Sync and Relay without losing source bytes, cursor or installed revision. Exact UTC START and explicit RELEASE bound the window to at most 15 minutes; the deadline is not a release.
- Recheck live 7420 and occupied dev 7421 container IDs, images, health, ports and mounts, and the reviewed immutable export image. Neither service may be stopped, replaced or written through the export. The export image is not local yet; an image pull is a separate reviewed action.
- Recheck Docker VM and scratch filesystem free bytes and quota, source DB/WAL/SHM and document bytes, and unique task resource-name absence. Minimum free bytes must exceed snapshot ceiling 2*(DB+WAL) plus archive ceiling max(10*(DB+documents), 1 GiB) plus 2 GiB headroom. Snapshot and partial archive coexist. STOP on unknown quota, writer, health or recovery.

## Phase A: sole named recovery writer, before source baseline

After every non-host writer and helper is quiet, the sole named host writer may take one freshly reviewed supported docket backup now. Backup itself writes the live backups/status area, so this is an explicit narrow exception to the no-write interval, not source-invariance proof. Identify exact new archive path, byte length and SHA-256; copy it to a protected off-volume owner/SYSTEM/Administrators-only location and verify byte equality without reading or logging archive contents. Retain both protected copies through export review.

Independently scratch-restore that exact archive into unique task-only volume dkt40-recovery-restore-20261128-A and retained container dkt40-recovery-restore-run-20261128-A, with no live source mount, no network/ports and exact image/UID/mount manifest. Verify archive manifest, zero missing documents and source-independent restored counts/checksums. Mark the restore container and volume for exact post-review release; keep the verified backup copies under protected retention. STOP on any recovery ambiguity. The source DB/WAL/SHM and SecretStore baseline is taken only after backup and restore verification, never before Phase A.

## Phase B: zero other writes, one-shot read-only export

Freeze all Docket writes and wakes, including the host writer except this read-only export. Capture DB/WAL/SHM size, mode, UID, mtime and inode, plus SecretStore agent-token and owner-key metadata only; never read, hash, copy or log secret values. Capture a stable read-only current-view count/checksum receipt. Any unexpected write or source metadata change means STOP.

The image Dockerfile declares VOLUME /data. The export container must have exactly three explicit mounts: docket-data at /source read-only; the same docket-data at /data read-only solely to suppress an anonymous writable volume; and unique task-created dkt40-current-export-20261128-B at /scratch writable. No other mount, host bind, network, port, device or privilege. A separate retained scratch-prep container may mount only this scratch volume at /data, satisfying the image VOLUME without mounting source; create /data/exports and /data/tmp for UID 10001. Verify both container manifests and absence of anonymous mounts.

The retained export container dkt40-current-export-run-20261128-B uses immutable reviewed image, UID 10001:10001, read-only rootfs, no network/ports, no healthcheck and TMPDIR=/scratch/tmp. Its only command is docket export --read-only-source --data-dir /source --out /scratch/exports/current.tar.gz. Do not use --rm. Recheck actual mount flags, image and exit before interpreting output. Verify gzip stream, manifest zero missing documents, current item/event/document counts and checksums, and compare with the Phase B stable read-only view. Do not expose archive bytes, paths within documents, or secrets in a Docket note.

Repeat DB/WAL/SHM and SecretStore metadata after export and require exact invariance; independently verify live/dev identities and health. Natural writes or ambiguous metadata fail the check, even if the archive is valid. The source/backup and export phases require separate independent action-time privacy, recovery, writer and resource verdicts before execution; PREP review does not authorize either phase.

## Exact release and current state

After independent readback, release only exact task-owned containers in order: recovery restore, scratch prep if created, export. Then release only their exact task-owned restore and export volumes. Verify each absent and live/dev unchanged. Keep protected backup copies under explicit retention; removal requires separate review and is not part of this export. On identity ambiguity, retain resources and STOP. No live restore, writable export on live /data, broad Docker cleanup, credential copy or Gameflow action.

Current state: audit_overflow, no fresh protected recovery receipt, no actual all-custodian/helper quiet, no action-time capacity/source baseline, no pulled export image and no one-shot export. DKT-40, DKT-2 and DKT-1 remain open; DKT-10 four-client evidence is separate.
