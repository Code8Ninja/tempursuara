export type ParseProgress = (pct: number, label: string) => void;

export async function parseTxt(file: File): Promise<string> {
  return await file.text();
}

export async function parsePdf(file: File, onProgress?: ParseProgress): Promise<string> {
  onProgress?.(5, "Loading PDF engine…");
  const pdfjs = await import("pdfjs-dist");
  const ver = (pdfjs as unknown as { version?: string }).version ?? "5.6.205";
  // pdf.js v4/v5 ships .mjs worker — unpkg matches installed version exactly
  const workerSrc = `https://unpkg.com/pdfjs-dist@${ver}/build/pdf.worker.min.mjs`;
  try {
    (pdfjs as unknown as { GlobalWorkerOptions: { workerSrc: string } }).GlobalWorkerOptions.workerSrc = workerSrc;
  } catch { /* ignore */ }

  const buf = await file.arrayBuffer();
  const loading = (pdfjs as unknown as { getDocument: (o: { data: ArrayBuffer }) => { promise: Promise<PdfDoc> } }).getDocument({ data: buf });
  const pdf = await loading.promise;
  let full = "";
  const n = pdf.numPages;
  for (let i = 1; i <= n; i++) {
    onProgress?.(Math.round((i / n) * 90) + 5, `Baca muka surat ${i}/${n}…`);
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    const strs = (tc.items as Array<{ str?: string }>).map((it) => it.str ?? "").join(" ");
    full += strs + "\n\n";
    // let UI breathe
    await new Promise((r) => setTimeout(r, 0));
  }
  onProgress?.(100, "Siap!");
  return full.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

interface PdfDoc { numPages: number; getPage(n: number): Promise<PdfPage>; }
interface PdfPage { getTextContent(): Promise<{ items: unknown[] }>; }

export async function parseDocx(file: File, onProgress?: ParseProgress): Promise<string> {
  onProgress?.(10, "Loading DOCX engine…");
  const mammoth = await import("mammoth");
  const buf = await file.arrayBuffer();
  onProgress?.(40, "Extract teks Word…");
  const res = await mammoth.extractRawText({ arrayBuffer: buf });
  onProgress?.(100, "Siap!");
  return (res.value || "").trim();
}

export async function parseImageOCR(file: File, onProgress?: ParseProgress): Promise<string> {
  onProgress?.(5, "Loading OCR engine (first time lambat sikit)…");
  const { createWorker } = await import("tesseract.js");
  const logger = (m: { status?: string; progress?: number }) => {
    if (typeof m.progress === "number") {
      const pct = Math.round(m.progress * 90) + 5;
      onProgress?.(pct, m.status === "recognizing text" ? `OCR tengah baca gambar… ${pct}%` : (m.status ?? "Working…"));
    }
  };
  const tryLangs = async (langs: string): Promise<string> => {
    const worker = await createWorker(langs, undefined, { logger });
    try {
      const url = URL.createObjectURL(file);
      try {
        const { data } = await worker.recognize(url);
        return (data.text || "").trim();
      } finally {
        URL.revokeObjectURL(url);
      }
    } finally {
      await worker.terminate();
    }
  };
  try {
    return await tryLangs("msa+eng+ind");
  } catch {
    onProgress?.(10, "Cuba OCR English pulak…");
    return await tryLangs("eng");
  }
}

export function guessTitleFromFile(name: string): string {
  return name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 80) || "Dokumen tanpa tajuk";
}
