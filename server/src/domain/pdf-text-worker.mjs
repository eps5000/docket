// DKT-797: parse untrusted PDF bytes away from the server event loop. Only
// bytes enter this worker; PDF URLs, remote fonts, scripts and eval are off.
import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy } from 'unpdf';

async function extract() {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(workerData.bytes), {
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      useWorkerFetch: false,
      disableAutoFetch: true,
      enableXfa: false,
      standardFontDataUrl: undefined,
      cMapUrl: undefined,
      maxImageSize: 16_777_216,
      verbosity: 0,
    });
    if (pdf.numPages > workerData.maxPages)
      return {
        text: null,
        reason: `the PDF has more than ${workerData.maxPages} ${workerData.maxPages === 1 ? 'page' : 'pages'}`,
      };
    const pages = [];
    let bytes = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const words = [];
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue;
        const part = item.str + (item.hasEOL ? '\n' : ' ');
        bytes += Buffer.byteLength(part, 'utf8');
        if (bytes > workerData.maxTextBytes)
          return { text: null, reason: 'the PDF has too much text' };
        words.push(part);
      }
      pages.push(words.join('').trim());
      page.cleanup();
    }
    const text = pages.filter(Boolean).join('\n\n');
    return text ? { text, reason: null } : { text: null, reason: 'the PDF has no readable text' };
  } catch (error) {
    return {
      text: null,
      reason:
        error?.name === 'PasswordException'
          ? 'the PDF is password-protected'
          : 'the PDF could not be read',
    };
  } finally {
    await pdf?.loadingTask.destroy();
  }
}

parentPort.postMessage(await extract());
