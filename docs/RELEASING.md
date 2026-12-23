# Releasing Docket

Docket releases are semver tags on `main`. A tag publishes the image under its version and a GitHub Release with notes and a `release.json` manifest; the host updater (DKT-100) installs releases from those. Owner decision: BUILD_SPEC §14, decision 73 (DKT-100 answer 2).

## Versions

| Build | Version | Example |
|---|---|---|
| A release tag `vX.Y.Z` | `X.Y.Z` | `0.1.0` |
| A prerelease tag `vX.Y.Z-rc.N` | `X.Y.Z-rc.N` | `0.1.0-rc.1` |
| Any other commit, after a release `vX.Y.Z` | `X.Y.(Z+1)-dev.<n>+g<sha>` | `0.1.1-dev.3+gabc1234` |
| Any other commit, after a prerelease `vX.Y.Z-rc.N` | `X.Y.Z-rc.N.dev.<n>+g<sha>` | `0.1.0-rc.1.dev.3+gabc1234` |
| A repository with no version tag | `0.0.1-dev.<n>+g<sha>` | `0.0.1-dev.842+g93bca51` |
| A local `docker build` with no build arguments | `0.0.0-local` | |

`<n>` is the number of commits since the tag and `<sha>` the short commit, both from `git describe`. Versions compare by semver precedence, ignoring the `+g<sha>` build part. So an untagged build always sorts above the tag it follows and below any version that could come next (the next patch, minor, major or rc), and a deploy of `main` is never offered an older release as an update. `server/tests/unit/release-manifest.test.ts` proves the ordering. Only `vX.Y.Z` and `vX.Y.Z-rc.N` tags count; any other tag is ignored.

## Who cuts a release, and when

An agent cuts a release from `main` on demand, after the owner accepts an epic's Release. Releases aren't cut on every merge: every `main` commit already publishes `sha-<short>` and moves `main`.

The first version is **0.1.0**, cut by the Release DKT-101 from the finished DKT-100 epic and installed by the owner with the Update button. DKT-104 cut only the prerelease `v0.1.0-rc.1` to test this pipeline.

## Cutting a release

1. Pick the commit: a commit on `main` whose `ci` and `image` runs are green (usually the tip of `main`).
2. Pick the version: a patch for fixes only, a minor for new features or a migration, a major for a break the updater can't carry. Use `vX.Y.Z-rc.N` first when the release needs a trial install.
3. If the release needs a newer host updater, raise `MIN_UPDATER` in `scripts/release-manifest.mjs` in a PR first.
4. Tag and push:
   ```
   git fetch origin
   git tag -a v0.1.0 -m "Docket 0.1.0" <commit>
   git push origin v0.1.0
   ```
5. Watch the `image` workflow for the tag (`gh run list --workflow image --branch v0.1.0`). It:
   - refuses a tag that isn't `vX.Y.Z` or `vX.Y.Z-rc.N`, or a commit that isn't on `main`;
   - builds the image with that version, then pushes GHCR `X.Y.Z` and `X.Y` (a prerelease pushes only `X.Y.Z-rc.N`; the tag build never pushes `sha-` or `main`, which stay the `main` commit's build);
   - reads `/app/release.json` back from the pushed image, checks that its version and commit match the tag, adds the pushed digest, and creates the GitHub Release with generated notes and `release.json` attached (marked as a prerelease for `-rc.N`).
6. Check the result: the Release page has the notes and `release.json`, and its `digest` equals `docker buildx imagetools inspect ghcr.io/eps5000/docket:X.Y.Z`.

**If the workflow fails** before the Release is created, fix the cause and re-run the failed jobs. The workflow never replaces an existing Release: to republish a version, delete the Release first (`gh release delete vX.Y.Z`), then re-run. Never move a published tag to another commit; cut the next version instead.

## The manifest

The Docker build writes `/app/release.json` with `scripts/release-manifest.mjs`. This legacy example predates separate ordinary and relay views.

```json
{
  "version": "0.1.0",
  "commit": "93bca513240fc0d980f12f457457fb7cb93bbd93",
  "migrations": 39,
  "tools": 58,
  "min_updater": "0.1.0"
}
```

| Field | Meaning | Source |
|---|---|---|
| `version` | The version above | The tag, or `git describe` (the image workflow passes it as the `DOCKET_VERSION` build argument, since `.git` isn't in the build context) |
| `commit` | The full commit SHA | `DOCKET_COMMIT`, the workflow's `github.sha` (`unknown` for a local build) |
| `migrations` | The migration count the release runs to | `server/src/db/migrations/meta/_journal.json` in the build |
| `tools` | The full relay tool count | The built server's `tools/list` (`TOOL_LIST` in `server/dist/mcp/register.js`) |
| `ordinary_tools` | Exact ordinary names on new images | Full catalog without `record_question_relay_discard` |
| `relay_tools` | Exact relay names on new images | Built server's full catalog |
| `min_updater` | The oldest host updater that can install it | `MIN_UPDATER` in `scripts/release-manifest.mjs` |

**Host prerequisite for split catalogs (DKT-816).** New builds require updater `0.1.1` or later. Version `0.1.0` checks the ordinary list against the full count and cannot install these builds. The host updater does not update itself. Before requesting an Update, the owner installs the reviewed updater from a checkout containing this fix, following [host installation](../tools/docket-deploy/README.md#install-the-host-updater). On Windows run Install, Start if stopped, then Verify with `-Expect Running`. Confirm a fresh updater report at `0.1.1` or later before using **Settings → Updates**.

The image's version is also its `org.opencontainers.image.version` label. Docket reads `/app/release.json` at startup as `APP_VERSION` (`server/src/version.ts`, falling back to `server/package.json`), so the MCP `whoami`, `GET /api/bootstrap`, backups, exports and Settings → Service health all show it.

An image can't hold its own digest, so the image's manifest has none. The `release.json` attached to the GitHub Release is the same JSON plus `"digest": "sha256:…"`, the digest the push returned; the updater pulls `ghcr.io/eps5000/docket@<digest>` and checks that it matches.

The script also runs by hand:

```
node scripts/release-manifest.mjs version          # this checkout's version
node scripts/release-manifest.mjs tags v0.1.0      # what a tag publishes
```
