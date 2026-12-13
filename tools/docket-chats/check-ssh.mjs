#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateConfig } from './lib/config.mjs';
import { createSshAdapter } from './lib/workers/ssh.mjs';

const [configPath, target, workDir] = process.argv.slice(2);
if (!configPath || !target || !workDir) {
  process.stderr.write('Usage: node check-ssh.mjs CONFIG_JSON SSH_ALIAS REMOTE_WORK_DIR\n');
  process.exit(2);
}
const config = validateConfig(JSON.parse(await readFile(resolve(configPath), 'utf8')));
const adapter = createSshAdapter(config);
try {
  const facts = await adapter.check({
    machine: { id: 'wm_check', kind: 'ssh', config: { target, work_dir: workDir } },
    agents: config.agents,
  });
  process.stdout.write(JSON.stringify(facts) + '\n');
  if (Object.values(facts.agents).some((state) => state !== 'ready')) process.exitCode = 1;
} catch {
  process.stderr.write('SSH machine check could not reach Node, git or the host.\n');
  process.exitCode = 1;
} finally {
  await adapter.close();
}
