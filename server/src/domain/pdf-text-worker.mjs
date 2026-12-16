// DKT-797: parse untrusted PDF bytes in a separate process. Only bytes enter;
// PDF URLs, remote fonts, scripts and eval are off. Linux enforces RLIMIT_DATA.
import { getDocumentProxy } from 'unpdf';

async function extract(input) {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(input.bytes), {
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
    if (pdf.numPages > input.maxPages)
      return {
        text: null,
        reason: `the PDF has more than ${input.maxPages} ${input.maxPages === 1 ? 'page' : 'pages'}`,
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
        if (bytes > input.maxTextBytes) return { text: null, reason: 'the PDF has too much text' };
        words.push(part);
      }
      pages.push(words.join('').trim());
      page.cleanup();
    }
    const text = pages.filter(Boolean).join('\n\n');
    if (Buffer.byteLength(text, 'utf8') > input.maxTextBytes)
      return { text: null, reason: 'the PDF has too much text' };
    return text ? { text, reason: null } : { text: null, reason: 'the PDF has no readable text' };
  } catch (error) {
    return {
      text: null,
      reason:
        error?.name === 'PasswordException'
          ? 'the PDF is password-protected'
          : /allocation failed|out of memory/i.test(error?.message ?? '')
            ? 'the PDF is too large to read'
            : 'the PDF could not be read',
    };
  } finally {
    await pdf?.loadingTask.destroy();
  }
}

process.once('message', async (input) => {
  const baselineRss = process.memoryUsage.rss();
  const memoryPoll = setInterval(() => {
    if (process.memoryUsage.rss() - baselineRss > input.maxMemoryBytes) process.exit(88);
  }, 25);
  try {
    const result = await extract(input);
    process.send?.(
      process.memoryUsage.rss() - baselineRss > input.maxMemoryBytes
        ? { text: null, reason: 'the PDF is too large to read' }
        : result,
    );
  } finally {
    clearInterval(memoryPoll);
  }
});
