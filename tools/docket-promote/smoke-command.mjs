#!/usr/bin/env node
import { smokeDecision } from './commands.mjs';
import { githubAdapters, hostSettings } from './command-host.mjs';

try {
  const settings = await hostSettings();
  const github = await githubAdapters(settings.repo);
  const result = await smokeDecision({
    accepted: process.env.DOCKET_PROMOTE_ACCEPTED_SHA,
    request: fetch,
    resolveCommit: github.resolveCommit,
    compare: github.compare,
    url: settings.url,
  });
  if (!result.ok) {
    console.error(`docket-promote smoke failed: ${result.reason}`);
    process.exitCode = 1;
  }
} catch {
  console.error('docket-promote smoke failed: host_configuration');
  process.exitCode = 1;
}
