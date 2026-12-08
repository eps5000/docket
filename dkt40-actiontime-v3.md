# DKT-40 installed current export: action-time PREP v3 / NO-GO

Source PR #246 is merged at 8f3ad6f9f3a57c505b5a6f28a9abf984f53a2d07; resulting-main CI 46115500614 and image 46115500639 passed. The published immutable image index is ghcr.io/eps5000/docket@sha256:f7789a7f54b6e3934f16326fee75cc62271dc8dd931cee278889567b8ee16020, with linux/amd64 manifest sha256:03070fc7bfccb42335ac0a1b9bdcbf267fad1badc6896d06ba563b5da5267456. This packet supersedes v2's two-mount assumption and is not a GO.

## Exact one-shot boundary

- Installed live service remains healthy on loopback 7420 and docket-data; occupied dev remains healthy on loopback 7421 and docket-dev-data. Neither is stopped, replaced or written through this export.
- The image Dockerfile declares VOLUME /data. The export container must therefore have exactly three explicit mounts: docket-data at /source read-only; the same docket-data at /data read-only solely to prevent Docker from creating an anonymous writable volume; and one uniquely named task-created scratch volume at /scratch writable. No other mount, host bind, network, port, device or privilege is permitted. Verify the actual manifest after creation and STOP on any anonymous or unexpected mount.
- Candidate scratch volume name: dkt40-current-export-20261128-0640. Confirm absence and exclusive task ownership before creating it. If directory prep is needed, a separate retained prep container may mount only this scratch volume at /data (satisfying the image VOLUME), with no source mount, network or port; create /data/exports and /data/tmp for UID 10001 only. Verify prep identity and exit before export.
- Candidate export container name: dkt40-current-export-run-20261128-0640. Run immutable image with UID 10001:10001, read-only rootfs, no network, no ports, no healthcheck and TMPDIR=/scratch/tmp. Its only command is docket export --read-only-source --data-dir /source --out /scratch/exports/current.tar.gz. Retain every task-created container and volume for independent readback; do not use --rm.

## Fresh STOP gates before any image pull or resource creation

1. DKT-3 host writer and coordinator independently identify the sole Docker writer, all current Docket run/relay/helper writers, and a bounded future exact UTC START to explicit RELEASE no-Docket-write/no-wake interval. Obtain actual ACK from every custodian, including DKT-1 and DKT-40. A due time is not an automatic RELEASE. If live writes or helper activity continue, STOP rather than claiming unchanged source metadata.
2. Take and independently verify a fresh protected recovery backup and scratch restore path. The old 00:26Z volume backup is historical only. Record archive path, size, SHA-256, manifest and restore receipt without archive contents or credentials. No live restore.
3. Recheck immutable image digest and schema, live/dev IDs, images, health, ports and mounts; prove candidate names absent and no other writer on scratch. The new image is not currently local; pulling it is part of a separately reviewed action gate.
4. At action time, measure source DB, WAL, SHM and document bytes and actual Docker VM/scratch filesystem free bytes. VACUUM snapshot and partial archive coexist: require free bytes greater than snapshot ceiling 2*(DB+WAL), plus archive ceiling max(10*(DB+documents), 1 GiB), plus 2 GiB headroom. Stop on unknown quota. Preliminary at 06:25Z: DB 24,526,848 bytes, WAL 4,317,792, SHM 32,768, documents about 3,939,467, Docker volume filesystem free about 760,215,547,904; these are not action-time proof.
5. Within the quiet interval, capture pre source DB/WAL/SHM size, mode, UID, mtime and inode, plus secret-file metadata only (agent-token and owner-key); never read, hash, copy or log secret values. Hash DB/WAL/SHM and document bytes only if the reviewed verifier requires it. Repeat after export and require unchanged metadata and agreed current-view counts/checksums. A natural write or ambiguous stat means STOP.
6. Obtain independent action-time privacy/recovery/resource verdict on the exact command and manifest before pull, prep, export, or cleanup. PREP v2 review alone is insufficient.

## After-action proof and release

- Inspect retained prep/export container IDs, image manifest, mount read/write flags, UID, rootfs, network/port absence and exit statuses. Verify gzip stream, manifest zero missing documents, current item/event/document counts and checksums, and bounded observation time; compare to a read-only current Docket view at the agreed stable instant. Do not publish archive bytes or secret values.
- Independently verify unchanged live/dev identities and source/SecretStore metadata. If all checks pass, remove only the exact proven task-created prep/export containers, then only the exact scratch volume; verify each absent and live/dev still healthy. If identity is ambiguous, retain resources for review. Never run ordinary writable export on live /data or restore into live.

## Current state

Independent PREP v2 passed, but v3 is unreviewed. Fresh recovery, writer ACKs, action-time capacity/source baseline, image pull and exact one-shot receipt are absent. DKT-40, DKT-2 and DKT-1 remain open; DKT-10 four-client acceptance is separate.
