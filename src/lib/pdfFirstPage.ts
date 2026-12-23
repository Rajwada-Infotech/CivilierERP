// A picture of a PDF's first page (pdf.js, loaded only when a PDF is shown), so a PDF layout drawing can sit in an
// <img> or on the markup canvas like a JPG or PNG. About 2400 px on the long side keeps lines sharp when zoomed.
export async function pdfFirstPage(base64: string): Promise<{ src: string; pages: number }> {
  const pdfjs = await import("pdfjs-dist");
  const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const task = pdfjs.getDocument({ data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(2400 / Math.max(base.width, base.height), 4) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport, background: "#ffffff" }).promise;
    return { src: canvas.toDataURL("image/png"), pages: doc.numPages };
  } finally {
    void task.destroy();
  }
}
