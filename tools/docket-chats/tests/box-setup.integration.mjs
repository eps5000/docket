// pnpm --filter @docket/shared build && node tools/docket-chats/tests/box-setup.integration.mjs
// Downloads and installs real packages in a disposable Linux container.
import { execFileSync } from 'node:child_process';
import { SUGGESTED_BOX_SETUP, boxProjectSchema } from '../../../shared/dist/index.js';

const { setup } = boxProjectSchema.parse({
  size: { vcpu: 2, ram_gib: 4, disk_gib: 10 },
  auto_delete_min: 1,
  setup: SUGGESTED_BOX_SETUP,
});
const checks = `
node -v | grep '^v22[.]'
pnpm -v
git --version
codex --version
claude --version
pwsh -v | grep '^PowerShell 7[.]'
docker -v
dockerd --version
docker buildx version
version=$(docker buildx version | awk '{print $2}')
dpkg --compare-versions "\${version#v}" ge 0.17
`;
console.time('Box setup and version checks');
execFileSync('docker', ['run', '--rm', '-i', 'ubuntu:24.04', 'bash', '-eo', 'pipefail'], {
  input: setup + '\n' + checks,
  stdio: ['pipe', 'inherit', 'inherit'],
});
console.timeEnd('Box setup and version checks');
