/** DKT-797: bounded PDF text rendition retained beside the original attachment. */
import { Worker } from 'node:worker_threads';

export type PdfTextRendition = { text: string | null; reason: string | null };
export const PDF_MAX_PAGES = 100;
export const PDF_MAX_TEXT_BYTES = 256 * 1024;
export const PDF_TIMEOUT_MS = 10_000;

export function extractPdfText(
  bytes: Uint8Array,
  limits: { maxPages?: number; maxTextBytes?: number; timeoutMs?: number } = {},
): Promise<PdfTextRendition> {
  const maxPages = limits.maxPages ?? PDF_MAX_PAGES;
  const maxTextBytes = limits.maxTextBytes ?? PDF_MAX_TEXT_BYTES;
  const timeoutMs = limits.timeoutMs ?? PDF_TIMEOUT_MS;
  if (timeoutMs <= 0)
    return Promise.resolve({ text: null, reason: 'reading the PDF took too long' });
  return new Promise((resolve) => {
    let worker: Worker;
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
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ text: null, reason: 'reading the PDF took too long' }),
      timeoutMs,
    );
    worker.once('message', (result: PdfTextRendition) => finish(result));
    worker.once('error', () => finish({ text: null, reason: 'the PDF could not be read' }));
    worker.once('exit', () => finish({ text: null, reason: 'the PDF could not be read' }));
  });
}
