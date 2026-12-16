/** DKT-797: bounded PDF text rendition retained beside the original attachment. */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type PdfTextRendition = { text: string | null; reason: string | null };
export const PDF_MAX_PAGES = 100;
export const PDF_MAX_TEXT_BYTES = 256 * 1024;
export const PDF_TIMEOUT_MS = 10_000;
// Linux RLIMIT_DATA bounds heap and anonymous mappings, including decoded PDF buffers.
export const PDF_MAX_MEMORY_BYTES = 384 * 1024 * 1024;
const PDF_MAX_QUEUED = 4;
const tooLarge: PdfTextRendition = { text: null, reason: 'the PDF is too large to read' };
const timedOut: PdfTextRendition = { text: null, reason: 'reading the PDF took too long' };
const unreadable: PdfTextRendition = { text: null, reason: 'the PDF could not be read' };
let queued = 0;
let tail: Promise<void> = Promise.resolve();

type Limits = {
  maxPages?: number;
  maxTextBytes?: number;
  timeoutMs?: number;
  maxMemoryBytes?: number;
};

export function extractPdfText(bytes: Uint8Array, limits: Limits = {}): Promise<PdfTextRendition> {
  if (queued >= PDF_MAX_QUEUED) return Promise.resolve(timedOut);
  queued++;
  const result = tail.then(() => extractOne(bytes, limits));
  tail = result.then(
    () => {
      queued--;
    },
    () => {
      queued--;
    },
  );
  return result;
}

function extractOne(bytes: Uint8Array, limits: Limits): Promise<PdfTextRendition> {
  const maxPages = limits.maxPages ?? PDF_MAX_PAGES;
  const maxTextBytes = limits.maxTextBytes ?? PDF_MAX_TEXT_BYTES;
  const timeoutMs = limits.timeoutMs ?? PDF_TIMEOUT_MS;
  const maxMemoryBytes = limits.maxMemoryBytes ?? PDF_MAX_MEMORY_BYTES;
  if (timeoutMs <= 0) return Promise.resolve(timedOut);
  return new Promise((resolve) => {
    const linux = process.platform === 'linux';
    const child = fork(fileURLToPath(new URL('./pdf-text-worker.mjs', import.meta.url)), [], {
      execPath: linux ? '/usr/bin/prlimit' : process.execPath,
      execArgv: linux
        ? [`--data=${maxMemoryBytes}`, '--', process.execPath, '--max-old-space-size=128']
        : ['--max-old-space-size=128'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let outcome: PdfTextRendition | null = null;
    const stop = (result: PdfTextRendition) => {
      if (outcome) return;
      outcome = result;
      child.kill();
    };
    const timer = setTimeout(() => stop(timedOut), timeoutMs);
    child.once('message', (message: PdfTextRendition) => stop(message));
    child.once('error', () => stop(unreadable));
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(outcome ?? (code === 0 ? unreadable : tooLarge));
    });
    child.send({ bytes: Buffer.from(bytes), maxPages, maxTextBytes, maxMemoryBytes }, (error) => {
      if (error) stop(unreadable);
    });
  });
}
