#!/usr/bin/env node
// DKT-451: saves one project's GitHub token in the runner's private home, read from stdin only.
// Usage: node save-github-token.mjs RUNNER_HOME PROJECT_KEY [--remove] < token
import { removeToken, saveToken } from './lib/workers/credentials.mjs';

const [home, project, flag] = process.argv.slice(2);
if (!home || !project || (flag && flag !== '--remove')) {
  process.stderr.write(
    'Usage: node save-github-token.mjs RUNNER_HOME PROJECT_KEY [--remove] < token\n',
  );
  process.exit(2);
}
// Typed at a terminal, the token would show on the screen: it must come through a pipe.
if (!flag && process.stdin.isTTY) {
  process.stderr.write(
    'Pipe the token in: read -rs T && printf %s "$T" | node save-github-token.mjs ...\n',
  );
  process.exit(2);
}
try {
  if (flag) {
    await removeToken(home, project);
    process.stdout.write(`The GitHub token of ${project} is removed.\n`);
  } else {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    await saveToken(home, project, input.trim());
    process.stdout.write(`A GitHub token is saved for ${project}.\n`);
  }
} catch {
  // Never echo what was given: it may be a token after all.
  process.stderr.write(
    'Not saved. Give a project key such as DKT and a GitHub token (github_pat_...) on stdin.\n',
  );
  process.exit(1);
}
