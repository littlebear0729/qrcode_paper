export type EccLevel = "L" | "M" | "Q" | "H";
export type LayoutChoice = "auto" | "2x2" | "3x3" | "4x4";
export type GridMode = Exclude<LayoutChoice, "auto">;

export interface EncodeOptions {
  chunkBytes: number;
  layout: LayoutChoice;
  ecc: EccLevel;
}

export interface QrBlock {
  index: number;
  total: number;
  payload: string;
  dataBytes: Uint8Array;
  chunkCrc: string;
  modules: number;
  png: string;
}

export interface EncodedDocument {
  id: string;
  crc: string;
  byteLength: number;
  blocks: QrBlock[];
  maxModules: number;
  ecc: EccLevel;
  createdAt: number;
}

export interface LayoutSpec {
  mode: GridMode;
  cols: number;
  rows: number;
  perPage: number;
  qrMm: number;
  pitchMm: number;
  cellWMm: number;
  cellHMm: number;
}

export interface PagePlan {
  pageNumber: number;
  totalPages: number;
  blocks: QrBlock[];
}

export interface ParsedBlock {
  docId: string;
  index: number;
  total: number;
  chunkCrc: string;
  data: Uint8Array;
}

export type GroupStatus = "complete" | "incomplete" | "corrupt";

export interface DecodedDoc {
  docId: string;
  expectedTotal: number;
  status: GroupStatus;
  text: string | null;
  byteLength: number;
  missing: number[];
  duplicates: number[];
  corruptChunks: number[];
  conflictingChunks: number[];
  pages: number[];
  fullCrcOk: boolean;
  lengthOk: boolean;
}

export interface PageScanInfo {
  page: number;
  found: number;
  retried: boolean;
}

export interface DecodeResult {
  docs: DecodedDoc[];
  pages: PageScanInfo[];
  totalQrFound: number;
  pageCount: number;
  fileName: string;
}
