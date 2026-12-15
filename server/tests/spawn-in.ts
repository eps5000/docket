import { spawn } from 'node:child_process';

export interface Ran {
  status: number | null;
  out: string;
}

/** Run a command line in a shell, in `cwd`, with the server still serving (async spawn). */
export function spawnIn(
  exe: string,
  args: string[],
  cwd: string,
  env: Record<string, string | undefined>,
  stdin?: string,
): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(exe, args, {
      cwd,
      env: { ...process.env, DOCKET_TOKEN: undefined, DOCKET_URL: undefined, ...env },
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (out += d.toString('utf8')));
    const timer = setTimeout(() => child.kill(), 120_000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, out: out.replace(/\r\n/g, '\n').trimEnd() });
    });
    // DKT-729: a child that exits before it reads its stdin closes the pipe (EPIPE, or EOF on
    // Windows). That is the child's answer, read from its status and output, not an error.
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
  });
}
