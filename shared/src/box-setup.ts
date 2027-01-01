// Settings > Workers inserts this text only on request. No project default.
export const SUGGESTED_BOX_SETUP = `(
set -eu
if [ "$(id -u)" != 0 ]; then root=sudo; else root=; fi
apt() { $root env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=1 -o APT::Update::Error-Mode=any "$@"; }
fetch() { curl -fsSL --retry 1 --retry-all-errors "$1" -o "$2"; }
apt update
apt install -y --no-install-recommends ca-certificates curl git util-linux xz-utils
. /etc/os-release
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fetch https://packages.microsoft.com/config/$ID/$VERSION_ID/packages-microsoft-prod.deb "$tmp/ms.deb"
$root dpkg -i "$tmp/ms.deb"
fetch https://download.docker.com/linux/$ID/gpg "$tmp/docker.asc"
$root install -m 644 "$tmp/docker.asc" /etc/apt/keyrings/docker.asc
echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" | $root tee /etc/apt/sources.list.d/docker.list
apt update
apt install -y --no-install-recommends powershell docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fetch https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz "$tmp/node.tar.xz"
echo "d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2  $tmp/node.tar.xz" | sha256sum -c -
$root tar -xJf "$tmp/node.tar.xz" -C /usr/local --strip-components=1
$root env PATH="/usr/local/bin:$PATH" npm install --fetch-retries=1 --no-audit -g pnpm@9.15.0 @openai/codex @anthropic-ai/claude-code
)`;
