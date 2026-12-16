/** DKT-797: bounded PDF text rendition retained beside the original attachment. */
import { Worker } from 'node:worker_threads';

export type PdfTextRendition = { text: string | null; reason: string | null };
export const PDF_MAX_PAGES = 100;
export const PDF_MAX_TEXT_BYTES = 256 * 1024;
export const PDF_TIMEOUT_MS = 10_000;
export const PDF_MAX_MEMORY_BYTES = 256 * 1024 * 1024;
const PDF_MEMORY_POLL_MS = 50;
const PDF_MAX_QUEUED = 4;
let queued = 0;
let tail: Promise<void> = Promise.resolve();

export function extractPdfText(
  bytes: Uint8Array,
  limits: {
    maxPages?: number;
    maxTextBytes?: number;
    timeoutMs?: number;
    maxMemoryBytes?: number;
  } = {},
): Promise<PdfTextRendition> {
  if (queued >= PDF_MAX_QUEUED)
    return Promise.resolve({ text: null, reason: 'reading the PDF took too long' });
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

function extractOne(
  bytes: Uint8Array,
  limits: {
    maxPages?: number;
    maxTextBytes?: number;
    timeoutMs?: number;
    maxMemoryBytes?: number;
  },
): Promise<PdfTextRendition> {
  const maxPages = limits.maxPages ?? PDF_MAX_PAGES;
  const maxTextBytes = limits.maxTextBytes ?? PDF_MAX_TEXT_BYTES;
  const timeoutMs = limits.timeoutMs ?? PDF_TIMEOUT_MS;
  const maxMemoryBytes = limits.maxMemoryBytes ?? PDF_MAX_MEMORY_BYTES;
  if (timeoutMs <= 0)
    return Promise.resolve({ text: null, reason: 'reading the PDF took too long' });
  return new Promise((resolve) => {
    let worker: Worker;
    const baselineRss = process.memoryUsage.rss();
    try {
      worker = new Worker(new URL('./pdf-text-worker.mjs', import.meta.url), {
        workerData: { bytes, maxPages, maxTextBytes },
        resourceLimits: { maxOldGenerationSizeMb: 128 },
        execArgv: [],
      });
    } catch {
      resolve({ text: null, reason: 'the PDF could not be read' });
      return;
    }
    let settled = false;
    const finish = (result: PdfTextRendition) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(memoryPoll);
      void worker.terminate().then(
        () => resolve(result),
        () => resolve(result),
      );
    };
    const timer = setTimeout(
      () => finish({ text: null, reason: 'reading the PDF took too long' }),
      timeoutMs,
    );
    const memoryPoll = setInterval(() => {
      if (process.memoryUsage.rss() - baselineRss > maxMemoryBytes)
        finish({ text: null, reason: 'the PDF is too large to read' });
    }, PDF_MEMORY_POLL_MS);
    worker.once('message', (result: PdfTextRendition) => finish(result));
    worker.once('error', (error) =>
      finish({
        text: null,
        reason:
          'code' in error && error.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? 'the PDF is too large to read'
            : 'the PDF could not be read',
      }),
    );
    worker.once('exit', () => finish({ text: null, reason: 'the PDF could not be read' }));
  });
}
