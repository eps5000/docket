const knownMinimums = new Map([
  ['@agentclientprotocol/codex-acp@2.14.0', '22.15.0'],
  ['@agentclientprotocol/codex-acp@2.12.0', '22.12.0'],
]);

function versionParts(value) {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(value || '');
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}

function compareVersions(left, right) {
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

function displayVersion(parts) {
  return parts[2] ? parts.join('.') : `${parts[0]}.${parts[1]}`;
}

export function nodeRequirementReason(config, nodeVersion = process.versions.node, stderr = '') {
  const packageSpec = (config.args || []).find((arg) =>
    /^@agentclientprotocol\/[a-z-]+@\d+\.\d+\.\d+$/.test(arg),
  );
  const label = packageSpec?.replace('@agentclientprotocol/', '').replace('@', ' ') || 'Agent';
  const declared = /^>=\s*(\d+(?:\.\d+)?(?:\.\d+)?)$/.exec(config.node_engines || '')?.[1];
  const inferred = /node:zlib|createZstdDecompress/.test(stderr) ? '22.15.0' : null;
  const minimums = [config.tested_node_min, declared, knownMinimums.get(packageSpec), inferred]
    .map(versionParts)
    .filter(Boolean);
  if (!minimums.length) return null;
  const required = minimums.reduce((max, value) => (compareVersions(value, max) > 0 ? value : max));
  const found = versionParts(nodeVersion);
  if (!found || compareVersions(found, required) >= 0) return null;
  return `${label} needs Node ${displayVersion(required)} or newer; found ${displayVersion(found)}`;
}
