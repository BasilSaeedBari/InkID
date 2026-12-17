import { PINNED_URLS } from "../config.js";

let pdfjsLibPromise = null;

export async function getPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import(PINNED_URLS.pdfjsModule).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = PINNED_URLS.pdfjsWorker;
      return lib;
    });
  }
  return pdfjsLibPromise;
}

/**
 * Render a single page (default page 1) of a PDF byte buffer to an offscreen canvas.
 * Immediately destroys the PDF.js document instance to keep memory bounded across 200+ files.
 */
export async function renderPdfPage(pdfBytes, pageNumber = 1, scale = 2.0) {
  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: pdfBytes.slice(), // pass copy so PDF.js worker transfer doesn't neuter caller buffer
    useSystemFonts: true,
    isEvalSupported: false,
  });

  let pdfDoc = null;
  try {
    pdfDoc = await loadingTask.promise;
    const pageCount = pdfDoc.numPages;
    if (pageCount < 1) {
      throw new Error("PDF contains no pages.");
    }
    const targetPage = Math.min(Math.max(1, pageNumber), pageCount);
    const page = await pdfDoc.getPage(targetPage);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    // Fill white background in case PDF page has transparent backdrop
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    return {
      pageCount,
      pageNumber: targetPage,
      width: canvas.width,
      height: canvas.height,
      scale,
      canvas,
      imageData,
    };
  } catch (err) {
    if (err && err.name === "PasswordException") {
      throw new Error("Password-protected PDF (unsupported).");
    }
    if (err && err.name === "InvalidPDFException") {
      throw new Error("Invalid or corrupted PDF file.");
    }
    throw err;
  } finally {
    if (pdfDoc) {
      try {
        await pdfDoc.destroy();
      } catch {
        // ignore cleanup errors
      }
    }
  }
}
