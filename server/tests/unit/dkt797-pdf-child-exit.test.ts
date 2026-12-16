import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { ChildProcess, ForkOptions } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { extractPdfText } from '../../src/domain/pdf-text.js';

const observed = vi.hoisted(() => ({ child: null as ChildProcess | null }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<{
    fork: (modulePath: string, args: string[], options: ForkOptions) => ChildProcess;
  }>();
  const { fileURLToPath } = await import('node:url');
  const fixture = fileURLToPath(new URL('../fixtures/dkt797-hang-child.mjs', import.meta.url));
  return {
    ...actual,
    fork: (_modulePath: string, args: string[], options: ForkOptions) => {
      const child = actual.fork(fixture, args, options);
      observed.child = child;
      return child;
    },
  };
});

it('kills and reaps a PDF child that cannot exit without the timeout kill', async () => {
  const extraction = extractPdfText(Buffer.from('%PDF-1.4\n'), { timeoutMs: 25 });
  try {
    const rendition = await Promise.race([
      extraction,
      delay(2_000).then(() => {
        throw new Error('PDF extraction did not terminate its hanging child');
      }),
    ]);
    expect(rendition).toEqual({ text: null, reason: 'reading the PDF took too long' });
    const child = observed.child;
    if (!child?.pid) throw new Error('PDF extractor did not start a child');
    expect(child.signalCode).toBe('SIGTERM');
    expect(child.exitCode).toBeNull();
    if (process.platform === 'linux') {
      const deadline = Date.now() + 500;
      while (existsSync(`/proc/${child.pid}`) && Date.now() < deadline) await delay(10);
      expect(existsSync(`/proc/${child.pid}`)).toBe(false);
    }
  } finally {
    observed.child?.kill();
  }
});
