import * as QRCode from "qrcode";
import { crc32Hex } from "./crc32";
import type { EccLevel, EncodedDocument, ParsedBlock, QrBlock } from "./types";

const FORMAT_VERSION = "1";
const PREFIX = `QRA4|${FORMAT_VERSION}|`;
const QUIET_MODULES = 4;
const PIPE = 0x7c;
const HEADER_FIELD_COUNT = 5;

const encoder = new TextEncoder();
const headerDecoder = new TextDecoder("utf-8", { fatal: false });

export function splitUtf8(text: string, maxBytes: number): Uint8Array[] {
  const bytes = encoder.encode(text);
  if (bytes.length === 0) return [];
  if (maxBytes < 8) throw new Error("每块字节数太小");

  const chunks: Uint8Array[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + maxBytes, bytes.length);
    if (end < bytes.length) {
      // Never split in the middle of a UTF-8 sequence: walk back over
      // continuation bytes (10xxxxxx) to the next character boundary.
      while (end > start && (bytes[end] & 0xc0) === 0x80) end--;
      if (end === start) end = Math.min(start + maxBytes, bytes.length);
    }
    chunks.push(bytes.subarray(start, end));
    start = end;
  }
  return chunks;
}

export function renderQr(payload: string, ecc: EccLevel): {
  canvas: HTMLCanvasElement;
  modules: number;
} {
  let created: QRCode.QRCode;
  try {
    created = QRCode.create(payload, { errorCorrectionLevel: ecc });
  } catch {
    const size = encoder.encode(payload).length;
    throw new Error(
      `单个二维码容量不足（${size} B，纠错 ${ecc}）。请减小“每码数据”或降低纠错级别。`,
    );
  }

  const modules = created.modules.size;
  const modulePx = Math.min(20, Math.max(4, Math.ceil(1400 / (modules + QUIET_MODULES * 2))));
  const sidePx = (modules + QUIET_MODULES * 2) * modulePx;
  const canvas = document.createElement("canvas");
  canvas.width = sidePx;
  canvas.height = sidePx;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器无法创建画布");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, sidePx, sidePx);
  ctx.fillStyle = "#000000";
  for (let row = 0; row < modules; row++) {
    for (let col = 0; col < modules; col++) {
      if (created.modules.get(row, col)) {
        ctx.fillRect(
          (col + QUIET_MODULES) * modulePx,
          (row + QUIET_MODULES) * modulePx,
          modulePx,
          modulePx,
        );
      }
    }
  }
  return { canvas, modules };
}

function yieldToUi(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

export async function encodeDocument(
  text: string,
  chunkBytes: number,
  ecc: EccLevel,
  onProgress?: (done: number, total: number) => void,
): Promise<EncodedDocument> {
  const fullBytes = encoder.encode(text);
  if (fullBytes.length === 0) throw new Error("请输入要编码的文本");

  const chunks = splitUtf8(text, chunkBytes);
  if (chunks.length === 0) throw new Error("请输入要编码的文本");
  if (chunks.length > 9999) {
    throw new Error("分块数量超过 9999，请增大每块字节数或缩短文本");
  }

  const crc = crc32Hex(fullBytes);
  const id = `${crc}-${fullBytes.length.toString(36).toUpperCase()}`;
  const total = chunks.length;
  const blocks: QrBlock[] = [];
  let maxModules = 0;

  for (let i = 0; i < chunks.length; i++) {
    const dataBytes = chunks[i];
    const chunkCrc = crc32Hex(dataBytes);
    const payload = `${PREFIX}${id}|${i + 1}/${total}|${chunkCrc}|${new TextDecoder().decode(dataBytes)}`;
    const { canvas, modules } = renderQr(payload, ecc);
    maxModules = Math.max(maxModules, modules);
    blocks.push({
      index: i + 1,
      total,
      payload,
      dataBytes,
      chunkCrc,
      modules,
      png: canvas.toDataURL("image/png"),
    });

    if (onProgress) onProgress(i + 1, total);
    if (i % 4 === 3) await yieldToUi();
  }

  return {
    id,
    crc,
    byteLength: fullBytes.length,
    blocks,
    maxModules,
    ecc,
    createdAt: Date.now(),
  };
}

export function parsePayloadBytes(bytes: Uint8Array): ParsedBlock | null {
  let start = 0;
  const fields: string[] = [];
  for (let i = 0; i < HEADER_FIELD_COUNT; i++) {
    const idx = bytes.indexOf(PIPE, start);
    if (idx < 0) return null;
    fields.push(headerDecoder.decode(bytes.subarray(start, idx)));
    start = idx + 1;
  }

  if (fields[0] !== "QRA4" || fields[1] !== FORMAT_VERSION) return null;
  const docId = fields[2];
  if (!/^[0-9A-F]{8}-[0-9A-Z]+$/.test(docId)) return null;

  const seq = fields[3].split("/");
  if (seq.length !== 2) return null;
  const index = Number(seq[0]);
  const total = Number(seq[1]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total)) return null;
  if (index < 1 || total < 1 || index > total || total > 9999) return null;

  const chunkCrc = fields[4];
  if (!/^[0-9A-F]{8}$/.test(chunkCrc)) return null;

  return {
    docId,
    index,
    total,
    chunkCrc,
    data: bytes.slice(start),
  };
}

export function parseDocId(docId: string): { crc: string; byteLength: number } | null {
  const match = /^([0-9A-F]{8})-([0-9A-Z]+)$/.exec(docId);
  if (!match) return null;
  const byteLength = parseInt(match[2], 36);
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) return null;
  return { crc: match[1], byteLength };
}
