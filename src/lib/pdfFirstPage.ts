// A picture of a PDF's page, the first unless asked for another (pdf.js, loaded only when a PDF is shown), so a PDF layout drawing can sit in an
// <img> or on the markup canvas like a JPG or PNG. About 2400 px on the long side keeps lines sharp when zoomed; the
// full-screen preview, which zooms further, asks for more.
export async function pdfFirstPage(base64: string, longSide = 2400, pageNo = 1): Promise<{ src: string; pages: number }> {
  const pdfjs = await import("pdfjs-dist");
  // The worker is built as its own .js file (Vite ?worker): a .mjs file is served as application/octet-stream by the
  // site's nginx, which browsers refuse to run as a module. One worker serves every PDF opened in this tab.
  if (!pdfjs.GlobalWorkerOptions.workerPort) {
    const PdfWorker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?worker")).default;
    pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
  }
  const task = pdfjs.getDocument({ data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(longSide / Math.max(base.width, base.height), 4) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport, background: "#ffffff" }).promise;
    return { src: canvas.toDataURL("image/png"), pages: doc.numPages };
  } finally {
    void task.destroy();
  }
}
