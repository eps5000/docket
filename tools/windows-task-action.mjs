import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HEADLESS_BUILD = 17763;

export function scheduledTaskAction({
  powershell,
  arguments: powerShellArguments,
  conhost,
  build,
  exists = existsSync,
}) {
  if (!powershell || !powerShellArguments || !conhost || !Number.isInteger(build) || build < 0) {
    throw new Error('A PowerShell path, arguments, conhost path, and Windows build are required.');
  }
  if (/["\r\n]/.test(powershell) || /["\r\n]/.test(conhost)) {
    throw new Error('Task executable paths must not contain quotes or line breaks.');
  }
  if (build < HEADLESS_BUILD) {
    return { execute: powershell, arguments: powerShellArguments };
  }
  if (!exists(conhost)) {
    throw new Error('Headless conhost.exe is unavailable; the existing task was left unchanged.');
  }
  return { execute: conhost, arguments: `--headless "${powershell}" ${powerShellArguments}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const flags = new Map();
    for (let i = 2; i < process.argv.length; i += 2) {
      if (!process.argv[i]?.startsWith('--') || process.argv[i + 1] === undefined) {
        throw new Error(
          'Expected --powershell, --arguments-base64, --conhost, and --build values.',
        );
      }
      flags.set(process.argv[i].slice(2), process.argv[i + 1]);
    }
    const encodedArguments = flags.get('arguments-base64');
    if (
      !encodedArguments ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encodedArguments)
    ) {
      throw new Error('Task arguments must be valid base64.');
    }
    const action = scheduledTaskAction({
      powershell: flags.get('powershell'),
      arguments: Buffer.from(encodedArguments, 'base64').toString('utf8'),
      conhost: flags.get('conhost'),
      build: Number(flags.get('build')),
    });
    // Windows PowerShell 5.1 decodes native stdout using the console OEM code
    // page. JSON Unicode escapes keep non-ASCII install paths byte-safe there.
    const asciiJson = JSON.stringify(action).replace(
      /[\u007f-\uffff]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    process.stdout.write(asciiJson + '\n');
  } catch (error) {
    process.stderr.write(`FAILED: ${error.message}\n`);
    process.exitCode = 1;
  }
}
