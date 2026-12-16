import { expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { extractPdfText } from '../../src/domain/pdf-text.js';

// A tiny standards-shaped PDF keeps the parser tests independent of the library's fixtures.
function pdf(pages: string[], compressedStream?: string): Buffer {
  const objects: string[] = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const firstPage = 3;
  objects.push(
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(' ')}] >>`,
  );
  for (const [index, value] of pages.entries()) {
    const stream = compressedStream ?? (value ? `BT /F1 12 Tf 20 50 Td (${value}) Tj ET` : '');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50000 100] /Resources << /Font << /F1 ${firstPage + pages.length * 2} 0 R >> >> /Contents ${firstPage + index * 2 + 1} 0 R >>`,
    );
    objects.push(
      `<< /Length ${Buffer.byteLength(stream)}${compressedStream ? ' /Filter [/ASCIIHexDecode /FlateDecode]' : ''} >>\nstream\n${stream}\nendstream`,
    );
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(body);
}

it('extracts ordinary PDF text and identifies a scan with no text', async () => {
  expect(await extractPdfText(pdf(['only-in-the-PDF marigold']))).toMatchObject({
    text: expect.stringContaining('only-in-the-PDF marigold'),
    reason: null,
  });
  expect(await extractPdfText(pdf(['']))).toEqual({
    text: null,
    reason: 'the PDF has no readable text',
  });
});

it('bounds pages, text bytes and extraction time with plain reasons', async () => {
  expect(await extractPdfText(pdf(['first', 'second']), { maxPages: 1 })).toEqual({
    text: null,
    reason: 'the PDF has more than 1 page',
  });
  expect(await extractPdfText(pdf(['a long line of text']), { maxTextBytes: 4 })).toEqual({
    text: null,
    reason: 'the PDF has too much text',
  });
  expect(await extractPdfText(pdf(['small']), { timeoutMs: 1 })).toEqual({
    text: null,
    reason: 'reading the PDF took too long',
  });
});

function linuxChildPids(): Set<number> {
  const pids = new Set<number>();
  for (const thread of readdirSync('/proc/self/task')) {
    // The test may run on a Vitest worker thread; a child can belong to any TID.
    let children: string;
    try {
      children = readFileSync(`/proc/self/task/${thread}/children`, 'utf8');
    } catch {
      continue; // A thread may have exited between readdir and readFile.
    }
    for (const pid of children.trim().split(/\s+/)) if (pid) pids.add(Number(pid));
  }
  return pids;
}

it.skipIf(process.platform !== 'linux')(
  'kills and reaps the PDF child before a timeout resolves',
  async () => {
    const before = linuxChildPids();
    const extraction = extractPdfText(pdf(['small']), { timeoutMs: 1 });
    // extractPdfText queues one microtask before it forks; stay in this event-loop
    // turn so the timeout cannot fire before we observe its direct child.
    await Promise.resolve();
    await Promise.resolve();
    const spawned = [...linuxChildPids()].filter((pid) => !before.has(pid));
    expect(spawned).toHaveLength(1);
    expect(await extraction).toEqual({ text: null, reason: 'reading the PDF took too long' });
    const pid = spawned[0]!;
    const deadline = Date.now() + 500;
    while (existsSync(`/proc/${pid}`) && Date.now() < deadline) await delay(10);
    expect(existsSync(`/proc/${pid}`)).toBe(false);
  },
);

it('stops a small compressed PDF before its decoded stream consumes server memory', async () => {
  const compressed = deflateSync(Buffer.alloc(320 * 1024 * 1024, 0x20));
  const bytes = pdf([''], `${compressed.toString('hex')}>`);
  expect(bytes.byteLength).toBeLessThan(1024 * 1024);
  const baseline = process.memoryUsage.rss();
  let largestParentGrowth = 0;
  const sample = setInterval(() => {
    largestParentGrowth = Math.max(largestParentGrowth, process.memoryUsage.rss() - baseline);
  }, 5);
  let rendition;
  try {
    rendition = await extractPdfText(bytes, {
      maxMemoryBytes: 256 * 1024 * 1024,
      timeoutMs: 5_000,
    });
  } finally {
    clearInterval(sample);
  }
  expect(rendition).toEqual({ text: null, reason: 'the PDF is too large to read' });
  expect(largestParentGrowth).toBeLessThan(128 * 1024 * 1024);
});

// The deployed server and CI run on Linux with /usr/bin/prlimit. Windows
// development runs the child-isolation regression above; its RSS check is a
// fallback, not an OS hard limit.
it.skipIf(process.platform !== 'linux')(
  'Linux refuses allocation beyond the PDF child data limit',
  async () => {
    const result = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
      const child = spawn(
        '/usr/bin/prlimit',
        [
          '--data=402653184',
          '--',
          process.execPath,
          '-e',
          'Buffer.alloc(512 * 1024 * 1024, 1); process.stdout.write("allocated")',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (part: string) => (stdout += part));
      child.once('error', reject);
      child.once('close', (code) => resolve({ code, stdout }));
    });
    expect(result.code).not.toBe(0);
    expect(result.stdout).not.toContain('allocated');
  },
);

it('counts separators between pages against the final UTF-8 text limit', async () => {
  const pages = Array.from({ length: 100 }, () => 'a'.repeat(2620));
  const rendition = await extractPdfText(pdf(pages));
  expect(rendition).toEqual({
    text: null,
    reason: 'the PDF has too much text',
  });
});

it('gives a plain damaged-file reason without returning partial text', async () => {
  expect(await extractPdfText(Buffer.from('%PDF-1.4\nnot a PDF'))).toEqual({
    text: null,
    reason: 'the PDF could not be read',
  });
});

it('gives a plain password reason without trying to unlock the PDF', async () => {
  const bytes = readFileSync(resolve('tests/fixtures/dkt797-password.pdf'));
  expect(await extractPdfText(bytes)).toEqual({
    text: null,
    reason: 'the PDF is password-protected',
  });
});
