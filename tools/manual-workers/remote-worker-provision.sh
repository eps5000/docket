#!/usr/bin/env bash
# remote-worker-provision.sh <box-name> [env-name]
#
# Takes a Namespace devbox from nothing to a paired Orca runtime environment
# that `orca orchestration worker-start --on <env>` can target. Headless, no UI.
#
# What it does (only on an unoccupied box after removing legacy forwards):
#   1. Creates the devbox (if missing) and configures SSH.
#   2. Ships the locally cached orcad Linux artifact + pinned Node 24 runtime.
#   3. Starts orcad-server.js detached (setsid/nohup; survives SSH disconnect),
#      bound to 127.0.0.1:6768 on the box, advertising ws://127.0.0.1:<local-port>.
#   4. Injects the configured Codex credential (mode 600) and verifies `codex login status`.
#   5. Starts a hidden, detached SSH tunnel <local-port> -> box:6768 on this machine.
#   6. Pairs: `orca environment add` with the pairing code from the orcad log.
#   7. Waits until `orca project setups --environment <id> --json` answers ok=true.
#
# Run from Git Bash. Secrets: the private credential is only ever copied, never printed.
set -euo pipefail
export MSYS_NO_PATHCONV=1

BOX="${1:?usage: remote-worker-provision.sh <box-name> [env-name]}"
ENV_NAME="${2:-$BOX}"
START_EPOCH=$(date +%s)

[[ "$BOX" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]*$ ]] || exit 2
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEVBOX="${DEVBOX:-$LOCALAPPDATA/Programs/devbox/devbox.exe}"
ORCA="${ORCA:-$LOCALAPPDATA/Programs/orca/resources/bin/orca.exe}"
SSH="${SSH:-${SYSTEMROOT:-$SystemRoot}/System32/OpenSSH/ssh.exe}"
export DOCKET_SSH="$SSH"
ALIAS="$BOX.devbox.namespace"

ORCAD_VER="0.1.0+624e93b39fbc"
ART_ROOT="${ART_ROOT:-$APPDATA/orca/orcad-artifacts}"
ART_DIR="$ART_ROOT/linux-x64-glibc/$ORCAD_VER"
NODE_TGZ="$ART_ROOT/node/archives/node-v24.22.1-linux-x64.tar.gz"
CODEX_AUTH="${CODEX_AUTH:?Set CODEX_AUTH to the Windows path of the private Codex credential}"
REMOTE_CODEX_FILE="${REMOTE_CODEX_FILE:?Set the absolute box-side Codex credential destination}"
REMOTE_DEPLOY_KEY="${REMOTE_DEPLOY_KEY:?Set the absolute box-side repository key path}"
WORKER_REPO="${WORKER_REPO:?Set owner/repository}"
WORKER_AUTHOR="${WORKER_AUTHOR:?Set the public Git author name}"
WORKER_EMAIL="${WORKER_EMAIL:?Set the public Git noreply email}"
for file in "$REMOTE_CODEX_FILE" "$REMOTE_DEPLOY_KEY"; do
  [[ "$file" =~ ^/[a-zA-Z0-9_./-]+$ && "$file" != *..* ]] || exit 2
done
[[ "$WORKER_REPO" =~ ^[a-zA-Z0-9_-]+/[a-zA-Z0-9_.-]+$ ]] || exit 2
[[ "$WORKER_AUTHOR" =~ ^[a-zA-Z0-9_-]+$ && "$WORKER_EMAIL" =~ ^[a-zA-Z0-9+_.-]+@users\.noreply\.github\.com$ ]] || exit 2
DEVBOX_YAML=$(cygpath -m "$HERE/devbox-docket.yaml")
BUNDLE=/tmp/orcad-bundle-$ORCAD_VER.tgz

say() { echo "[provision] $*"; }
rssh() { "$SSH" -o ClearAllForwardings=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=25 "$ALIAS" "$@"; }

# ---------- 1. Box ----------
if "$DEVBOX" list 2>/dev/null | grep -qw "$BOX"; then
  say "devbox $BOX already exists"
else
  say "creating devbox $BOX"
  "$DEVBOX" create --name "$BOX" --from "$DEVBOX_YAML" --no_checkout \
    --auto_stop_idle_timeout 6h --purpose "Orca remote worker host ($ENV_NAME)"
fi
"$DEVBOX" configure-ssh "$BOX" >/dev/null 2>&1 || "$DEVBOX" configure-ssh "$BOX"

say "waiting for SSH"
for i in $(seq 1 12); do
  if rssh true 2>/dev/null; then break; fi
  [ "$i" = 12 ] && { say "SSH to $ALIAS never came up"; exit 1; }
  sleep 10
done

BOX_HOME=$(rssh 'printf "%s" "$HOME"')
[[ "$BOX_HOME" =~ ^/[a-zA-Z0-9_./-]+$ ]] || exit 2
# ---------- 2. Payload ----------
if rssh "test -f '$BOX_HOME/orcad/runtime/$ORCAD_VER/orcad-server.js'" 2>/dev/null; then
  say "orcad runtime already on box"
else
  say "shipping orcad runtime + node"
  [ -f "$BUNDLE" ] || tar czf "$BUNDLE" -C "$(dirname "$ART_DIR")" "$ORCAD_VER"
  BUNDLE_W=$(cygpath -w "$BUNDLE" | sed 's|\\|/|g')
  "$DEVBOX" upload "$BOX" "$BUNDLE_W" "$BOX_HOME/orcad-payload/orcad-bundle.tgz" --mkdir --force
  "$DEVBOX" upload "$BOX" "$NODE_TGZ" "$BOX_HOME/orcad-payload/node.tar.gz" --mkdir --force
  rssh 'set -e
    mkdir -p ~/orcad/runtime ~/orcad/node-tmp
    tar xzf ~/orcad-payload/orcad-bundle.tgz -C ~/orcad/runtime
    tar xzf ~/orcad-payload/node.tar.gz -C ~/orcad/node-tmp --strip-components=1
    SHA=$(sha256sum ~/orcad/node-tmp/bin/node | cut -d" " -f1)
    PIN=$(cat ~/orcad/runtime/'"$ORCAD_VER"'/.runtime-node)
    [ "$SHA" = "$PIN" ] || { echo "node sha $SHA does not match pin $PIN" >&2; exit 1; }
    mkdir -p ~/orcad/runtime/runtimes/node-$SHA/bin
    cp ~/orcad/node-tmp/bin/node ~/orcad/runtime/runtimes/node-$SHA/bin/node
    rm -rf ~/orcad/node-tmp ~/orcad-payload'
fi

# ---------- 3. Local tunnel port (recorded on the box so re-runs agree) ----------
PORT=$(rssh 'cat ~/orcad/local-port 2>/dev/null' || true)
if [ -z "$PORT" ]; then
  PORT=16768
  while netstat -ano 2>/dev/null | grep -q "127.0.0.1:$PORT .*LISTENING"; do PORT=$((PORT+1)); done
  rssh "echo $PORT > ~/orcad/local-port"
fi
[[ "$PORT" =~ ^[0-9]{1,5}$ ]] || exit 2
say "tunnel local port: $PORT"

# ---------- 4. Start orcad (detached, survives disconnect) ----------
if rssh 'pgrep -f "[o]rcad-server\.js" >/dev/null' 2>/dev/null; then
  say "orcad already running on box"
else
  say "starting orcad-server"
  rssh 'set -e
    PIN=$(cat ~/orcad/runtime/'"$ORCAD_VER"'/.runtime-node)
    cd ~/orcad/runtime/'"$ORCAD_VER"'
    setsid nohup ~/orcad/runtime/runtimes/node-$PIN/bin/node orcad-server.js \
      --port 6768 --bind 127.0.0.1 --pairing-address 127.0.0.1:'"$PORT"' --json \
      > ~/orcad/orcad.log 2>&1 < /dev/null &
    exit 0'
fi
say "waiting for orcad readiness"
PAIR=""
for i in $(seq 1 24); do
  if rssh 'grep -q "orca_server_ready" ~/orcad/orcad.log' 2>/dev/null; then
    PAIR=$(rssh 'grep -o "orca://pair?code=[A-Za-z0-9_-]*" ~/orcad/orcad.log | tail -1')
    break
  fi
  sleep 5
done
[ -n "$PAIR" ] || { say "orcad never published readiness; box log: ~/orcad/orcad.log"; exit 1; }

# ---------- 5. Codex credential ----------
say "injecting codex credential"
"$DEVBOX" upload "$BOX" "$CODEX_AUTH" "$REMOTE_CODEX_FILE" --mkdir --force >/dev/null
rssh "chmod 600 '$REMOTE_CODEX_FILE'"
rssh '
  if ! command -v codex >/dev/null 2>&1; then npm i -g @openai/codex >/dev/null 2>&1; fi
  codex login status 2>&1 | grep -qi "logged in" && echo CODEX_OK || echo CODEX_FAIL' | tail -1 | grep -q CODEX_OK \
  || { say "codex login status did not confirm a login"; exit 1; }
say "codex: logged in"

# ---------- 5a. Suppress the codex update prompt ----------
# An "Agent startup blocked: agent-update-prompt" kills a dispatch before it starts.
say "disabling the codex update prompt"
rssh 'f=~/.codex/config.toml
  if [ -f "$f" ] && grep -q "^check_for_update_on_startup" "$f"; then echo UPD_ALREADY; exit 0; fi
  mkdir -p ~/.codex
  if [ -f "$f" ]; then cp "$f" "$f.bak-$(date +%s)"; printf "check_for_update_on_startup = false\n\n" | cat - "$f" > "$f.new" && mv "$f.new" "$f";
  else printf "check_for_update_on_startup = false\n" > "$f"; fi
  grep -q "^check_for_update_on_startup = false" "$f" && echo UPD_OK || echo UPD_FAIL' | tail -1 | grep -qE 'UPD_OK|UPD_ALREADY' \
  || { say "could not disable the codex update prompt"; exit 1; }
say "codex: update prompt disabled"

# ---------- 5b. Install the client without any box-wide Docket credentials ----------
node --experimental-strip-types "$(cygpath -m "$HERE/render-client.mjs")" | rssh 'set -e
  mkdir -p /workspaces/_producer
  cd /workspaces/_producer
  cat > docket-mcp-bridge.cjs.new
  mv docket-mcp-bridge.cjs.new docket-mcp-bridge.cjs'
node --experimental-strip-types "$(cygpath -m "$HERE/render-client.mjs")" wait | rssh 'set -e
  cd /workspaces/_producer
  cat > docket-wait.sh.new
  chmod 755 docket-wait.sh.new
  mv docket-wait.sh.new docket-wait.sh'
"$DEVBOX" upload "$BOX" "$(cygpath -m "$HERE/docket-mcp.cjs")" /workspaces/_producer/docket-mcp.cjs --mkdir --force >/dev/null
"$DEVBOX" upload "$BOX" "$(cygpath -m "$HERE/receive-channel.cjs")" /workspaces/_producer/receive-channel.cjs --mkdir --force >/dev/null

# ---------- 5c. Repo-scoped GitHub push (write deploy key) ----------
PUBKEY=$(rssh "key='$REMOTE_DEPLOY_KEY'; "'test -f "$key" || ssh-keygen -t ed25519 -f "$key" -N "" -C docket-worker >/dev/null
  grep -q "Host github.com" ~/.ssh/config 2>/dev/null || printf "Host github.com\n  IdentityFile %s\n  IdentitiesOnly yes\n" "$key" >> ~/.ssh/config
  ssh-keygen -F github.com >/dev/null 2>&1 || ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null
  cat "$key.pub"' | tail -1)
if ! gh api "repos/$WORKER_REPO/keys" -q '.[].key' 2>/dev/null | grep -q "${PUBKEY% *}"; then
  gh api "repos/$WORKER_REPO/keys" -f title="$BOX (Namespace box, coordinator-managed)" -f key="$PUBKEY" -F read_only=false >/dev/null \
    && say "github: write deploy key added" || say "github: deploy key add FAILED (push will not work)"
else
  say "github: deploy key already registered"
fi
# The clone usually arrives later via `orca project setup-clone`, so rewrite the
# https URL to SSH globally instead of editing a remote that may not exist yet.
rssh "git config --global url.'git@github.com:$WORKER_REPO.git'.insteadOf 'https://github.com/$WORKER_REPO.git'"
rssh "cd /workspaces/docket 2>/dev/null && git remote set-url origin 'git@github.com:$WORKER_REPO.git' || true"
rssh "git config --global user.name '$WORKER_AUTHOR' && git config --global user.email '$WORKER_EMAIL'"

# ---------- 6. Tunnel on this machine ----------
if netstat -ano 2>/dev/null | grep -q "127.0.0.1:$PORT .*LISTENING"; then
  say "tunnel already listening on $PORT"
else
  say "starting hidden ssh tunnel $PORT -> $BOX:6768 (keep-alive exec)"
  # Not -N: run a chatty keep-alive loop so the session is an active exec channel with
  # periodic traffic — Namespace idle detection ignores port-forward-only sessions and
  # idle-stops the box (2026-12-21 incident: both worker hosts destroyed mid-work).
  powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath \$env:DOCKET_SSH -ArgumentList '-T','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=30','-o','StrictHostKeyChecking=accept-new','-L','127.0.0.1:${PORT}:127.0.0.1:6768','$ALIAS','while true; do echo keepalive; sleep 120; done'"
  for i in $(seq 1 10); do
    netstat -ano 2>/dev/null | grep -q "127.0.0.1:$PORT .*LISTENING" && break
    [ "$i" = 10 ] && { say "tunnel never started listening on $PORT"; exit 1; }
    sleep 2
  done
fi

# ---------- 7. Pair ----------
ENV_ID=$("$ORCA" environment list --json 2>/dev/null | node -e '
  const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
  const name=process.argv[1];
  const hit=(d.result?.environments||[]).find(e=>e.name===name);
  if (hit) process.stdout.write(hit.id);' "$ENV_NAME" || true)
if [ -n "$ENV_ID" ]; then
  # A saved record can point at a dead or replaced box (wrong port, old pairing).
  if "$ORCA" project setups --environment "$ENV_ID" --json 2>/dev/null | node -e '
      const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
      process.exit(d.ok===true?0:1);'; then
    say "environment $ENV_NAME already saved and answering ($ENV_ID)"
  else
    say "environment $ENV_NAME saved but stale; re-pairing"
    "$ORCA" environment rm --environment "$ENV_ID" --json >/dev/null 2>&1 || true
    ENV_ID=""
  fi
fi
if [ -z "$ENV_ID" ]; then
  say "pairing environment $ENV_NAME"
  ENV_ID=$("$ORCA" environment add --name "$ENV_NAME" --pairing-code "$PAIR" --json | node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    if (!d.ok) { console.error(JSON.stringify(d.error)); process.exit(1); }
    process.stdout.write(d.result.environment.id);')
fi
[ -n "$ENV_ID" ] || { say "pairing failed"; exit 1; }

# ---------- 8. Prove the paired runtime answers ----------
say "waiting for the paired runtime to answer"
OK=""
for i in $(seq 1 24); do
  if "$ORCA" project setups --environment "$ENV_ID" --json 2>/dev/null | node -e '
      const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
      process.exit(d.ok===true?0:1);' ; then OK=1; break; fi
  sleep 5
done
[ -n "$OK" ] || { say "paired runtime never answered ok=true"; exit 1; }

ELAPSED=$(( $(date +%s) - START_EPOCH ))
say "DONE in ${ELAPSED}s"
say "environment id:   $ENV_ID"
say "environment name: $ENV_NAME"
say "tunnel:           127.0.0.1:$PORT -> $ALIAS:6768 (hidden ssh.exe; restart this script after a reboot to restore it)"
echo "$ENV_ID"
