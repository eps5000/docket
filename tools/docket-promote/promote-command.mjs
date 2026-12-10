#!/usr/bin/env node
import { promoteDecision, promoteExitCode } from './commands.mjs';
import {
  deploy,
  deployProcesses,
  githubAdapters,
  hostSettings,
  liveCommit,
  updaterState,
} from './command-host.mjs';

try {
  const settings = await hostSettings();
  const github = await githubAdapters(settings.repo);
  const result = await promoteDecision({
    accepted: process.env.DOCKET_PROMOTE_ACCEPTED_SHA,
    config: settings.config,
    updaterState,
    deployProcesses,
    readLive: () => liveCommit(fetch, github.resolveCommit, settings.url),
    compare: github.compare,
    deploy: (sha, config) => deploy(sha, config, settings.root),
  });
  if (!result.ok) {
    console.error(`docket-promote command failed: ${result.reason}`);
    process.exitCode = promoteExitCode(result.reason);
  }
} catch {
  console.error('docket-promote command failed: host_configuration');
  process.exitCode = 21;
}
