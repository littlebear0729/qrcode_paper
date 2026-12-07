import * as pdfjs from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import zxingWasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { crc32Hex } from "./crc32";
import { parseDocId, parsePayloadBytes } from "./encode";
import type { DecodeResult, DecodedDoc, PageScanInfo, ParsedBlock } from "./types";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) => (path.endsWith(".wasm") ? zxingWasmUrl : prefix + path),
  },
});

const BASE_RENDER_WIDTH = 2600;
const RETRY_RENDER_WIDTH = 3800;
const MAX_PDF_BYTES = 120 * 1024 * 1024;

interface AccumulatedBlock {
  data: Uint8Array;
  crc: string;
  valid: boolean;
  page: number;
}

interface Group {
  docId: string;
  total: number;
  totals: Set<number>;
  blocks: Map<number, AccumulatedBlock>;
  duplicates: Set<number>;
  corrupt: Set<number>;
  conflicts: Set<number>;
  pages: Set<number>;
}

export interface DecodeProgress {
  page: number;
  totalPages: number;
  foundOnPage: number;
  totalFound: number;
  retried: boolean;
}

function addToGroup(
  groups: Map<string, Group>,
  parsed: ParsedBlock,
  page: number,
): void {
  let group = groups.get(parsed.docId);
  if (!group) {
    group = {
      docId: parsed.docId,
      total: parsed.total,
      totals: new Set(),
      blocks: new Map(),
      duplicates: new Set(),
      corrupt: new Set(),
      conflicts: new Set(),
      pages: new Set(),
    };
    groups.set(parsed.docId, group);
  }
  group.totals.add(parsed.total);
  group.pages.add(page);
  const valid = crc32Hex(parsed.data) === parsed.chunkCrc;
  if (!valid) group.corrupt.add(parsed.index);

  const existing = group.blocks.get(parsed.index);
  if (!existing) {
    group.blocks.set(parsed.index, {
      data: parsed.data,
      crc: parsed.chunkCrc,
      valid,
      page,
    });
    return;
  }

  group.duplicates.add(parsed.index);
  const sameBytes =
    existing.data.length === parsed.data.length &&
    existing.data.every((byte, i) => byte === parsed.data[i]);

  if (existing.valid && valid && !sameBytes) {
    group.conflicts.add(parsed.index);
    return;
  }
  if (!existing.valid && valid) {
    group.blocks.set(parsed.index, {
      data: parsed.data,
      crc: parsed.chunkCrc,
      valid,
      page,
    });
    group.corrupt.delete(parsed.index);
    return;
  }
  if (existing.valid !== valid && sameBytes) {
    if (valid) group.corrupt.delete(parsed.index);
    return;
  }
  if (!sameBytes) group.conflicts.add(parsed.index);
}

function finalizeGroup(group: Group): DecodedDoc {
  const missing: number[] = [];
  for (let i = 1; i <= group.total; i++) {
    if (!group.blocks.has(i)) missing.push(i);
  }

  const totalsConflict = group.totals.size > 1;
  const ordered: Uint8Array[] = [];
  if (missing.length === 0) {
    for (let i = 1; i <= group.total; i++) {
      ordered.push(group.blocks.get(i)!.data);
    }
  }

  const complete = missing.length === 0;
  let byteLength = 0;
  let full = new Uint8Array(0);
  if (complete) {
    for (const part of ordered) byteLength += part.length;
    full = new Uint8Array(byteLength);
    let offset = 0;
    for (const part of ordered) {
      full.set(part, offset);
      offset += part.length;
    }
  } else {
    for (const block of group.blocks.values()) byteLength += block.data.length;
  }

  const parsedId = parseDocId(group.docId);
  const lengthOk = complete && parsedId ? parsedId.byteLength === byteLength : false;
  const fullCrcOk = complete && parsedId ? parsedId.crc === crc32Hex(full) : false;
  let text: string | null = null;
  let decodeOk = true;
  if (complete) {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(full);
    } catch {
      decodeOk = false;
    }
  }

  const corrupt =
    totalsConflict ||
    group.corrupt.size > 0 ||
    group.conflicts.size > 0 ||
    (missing.length === 0 && (!fullCrcOk || !lengthOk || !decodeOk));

  const status: DecodedDoc["status"] = corrupt
    ? "corrupt"
    : missing.length > 0
      ? "incomplete"
      : "complete";

  return {
    docId: group.docId,
    expectedTotal: group.total,
    status,
    text: status === "complete" ? text : null,
    byteLength,
    missing,
    duplicates: [...group.duplicates].sort((a, b) => a - b),
    corruptChunks: [...group.corrupt].sort((a, b) => a - b),
    conflictingChunks: [...group.conflicts].sort((a, b) => a - b),
    pages: [...group.pages].sort((a, b) => a - b),
    fullCrcOk,
    lengthOk,
  };
}

async function scanCanvas(
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  denoise = false,
  rect?: { x: number; y: number; width: number; height: number },
): Promise<ParsedBlock[]> {
  const imageData = rect
    ? context.getImageData(rect.x, rect.y, rect.width, rect.height)
    : context.getImageData(0, 0, canvas.width, canvas.height);
  const results = await readBarcodes(imageData, {
    formats: ["QRCode"],
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
    tryDenoise: denoise,
    maxNumberOfSymbols: 32,
  });
  const parsed: ParsedBlock[] = [];
  for (const result of results) {
    if (!result.isValid || result.format !== "QRCode") continue;
    const block = parsePayloadBytes(result.bytes);
    if (block) parsed.push(block);
  }
  return parsed;
}

async function renderPageToCanvas(
  pdf: pdfjs.PDFDocumentProxy,
  pageNumber: number,
  targetWidth: number,
): Promise<{ canvas: HTMLCanvasElement; context: CanvasRenderingContext2D }> {
  const page = await pdf.getPage(pageNumber);
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(targetWidth / base.width, 8);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("浏览器无法创建画布");
    await page.render({ canvas, canvasContext: context, viewport, intent: "display" }).promise;
    return { canvas, context };
  } finally {
    page.cleanup();
  }
}

function quadrantScan(
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
): Promise<ParsedBlock[]>[] {
  const width = canvas.width;
  const height = canvas.height;
  const halfW = Math.ceil(width / 2);
  const halfH = Math.ceil(height / 2);
  const overlapX = Math.round(width * 0.08);
  const overlapY = Math.round(height * 0.08);
  const rects = [
    { x: 0, y: 0, width: Math.min(width, halfW + overlapX), height: Math.min(height, halfH + overlapY) },
    {
      x: Math.max(0, halfW - overlapX),
      y: 0,
      width: width - Math.max(0, halfW - overlapX),
      height: Math.min(height, halfH + overlapY),
    },
    { x: 0, y: Math.max(0, halfH - overlapY), width: Math.min(width, halfW + overlapX), height: height - Math.max(0, halfH - overlapY) },
    {
      x: Math.max(0, halfW - overlapX),
      y: Math.max(0, halfH - overlapY),
      width: width - Math.max(0, halfW - overlapX),
      height: height - Math.max(0, halfH - overlapY),
    },
  ];
  return rects.map((rect) => scanCanvas(canvas, context, false, rect));
}

export async function decodePdf(
  file: File,
  onProgress?: (progress: DecodeProgress) => void,
): Promise<DecodeResult> {
  if (file.size > MAX_PDF_BYTES) {
    throw new Error("PDF 超过 120 MB，请拆分后再试");
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({
    data,
    useSystemFonts: true,
  });

  let pdf: pdfjs.PDFDocumentProxy;
  try {
    pdf = await task.promise;
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") {
      throw new Error("这个 PDF 有密码保护，请先解除密码后再上传");
    }
    throw new Error(`无法打开 PDF：${error instanceof Error ? error.message : String(error)}`);
  }

  const groups = new Map<string, Group>();
  const pages: PageScanInfo[] = [];
  let totalQrFound = 0;

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      let { canvas, context } = await renderPageToCanvas(pdf, pageNumber, BASE_RENDER_WIDTH);
      let found = await scanCanvas(canvas, context);
      let retried = false;

      if (found.length === 0) {
        retried = true;
        canvas.width = 0;
        canvas.height = 0;
        ({ canvas, context } = await renderPageToCanvas(pdf, pageNumber, RETRY_RENDER_WIDTH));
        found = await scanCanvas(canvas, context, true);
        if (found.length === 0) {
          const quadrants = await Promise.all(quadrantScan(canvas, context));
          const seen = new Set<string>();
          found = [];
          for (const chunk of quadrants) {
            for (const block of chunk) {
              const key = `${block.docId}|${block.index}|${block.chunkCrc}`;
              if (seen.has(key)) continue;
              seen.add(key);
              found.push(block);
            }
          }
        }
      }

      for (const block of found) {
        addToGroup(groups, block, pageNumber);
      }
      totalQrFound += found.length;
      pages.push({ page: pageNumber, found: found.length, retried });
      canvas.width = 0;
      canvas.height = 0;

      onProgress?.({
        page: pageNumber,
        totalPages: pdf.numPages,
        foundOnPage: found.length,
        totalFound: totalQrFound,
        retried,
      });
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    }
  } finally {
    await pdf.destroy();
  }

  const docs = [...groups.values()]
    .map(finalizeGroup)
    .sort((a, b) => a.docId.localeCompare(b.docId));

  return {
    docs,
    pages,
    totalQrFound,
    pageCount: pages.length,
    fileName: file.name,
  };
}
