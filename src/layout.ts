import type { GridMode, LayoutChoice, LayoutSpec, PagePlan, QrBlock } from "./types";

export const PAGE_W_MM = 210;
export const PAGE_H_MM = 297;
export const MARGIN_MM = 11;
export const HEADER_MM = 18;
export const FOOTER_MM = 9;
export const GRID_TOP_MM = MARGIN_MM + HEADER_MM;
export const GRID_BOTTOM_MM = PAGE_H_MM - MARGIN_MM - FOOTER_MM;
export const GRID_W_MM = PAGE_W_MM - MARGIN_MM * 2;
export const GRID_H_MM = GRID_BOTTOM_MM - GRID_TOP_MM;

export const LABEL_MM = 5;
export const CELL_PAD_MM = 2;
export const MIN_PITCH_MM = 0.28;
export const WARN_PITCH_MM = 0.26;

const MODES: GridMode[] = ["2x2", "3x3", "4x4"];
const QUIET_MODULES = 4;

function buildLayout(mode: GridMode): LayoutSpec {
  const cols = Number(mode[0]);
  const rows = cols;
  const cellWMm = GRID_W_MM / cols;
  const cellHMm = GRID_H_MM / rows;
  const qrMm = Math.min(
    cellWMm - CELL_PAD_MM * 2,
    cellHMm - CELL_PAD_MM * 2 - LABEL_MM - 1,
  );
  return {
    mode,
    cols,
    rows,
    perPage: cols * rows,
    qrMm,
    pitchMm: qrMm / (177 + QUIET_MODULES * 2),
    cellWMm,
    cellHMm,
  };
}

export const LAYOUTS: Record<GridMode, LayoutSpec> = {
  "2x2": buildLayout("2x2"),
  "3x3": buildLayout("3x3"),
  "4x4": buildLayout("4x4"),
};

export function layoutForMode(mode: GridMode, maxModules: number): LayoutSpec {
  const base = LAYOUTS[mode];
  return {
    ...base,
    pitchMm: base.qrMm / (maxModules + QUIET_MODULES * 2),
  };
}

/**
 * Pick the densest grid that still leaves a comfortable printed module pitch.
 * The pitch threshold keeps 4x4 from being chosen for very large QR versions.
 */
export function chooseLayout(
  choice: LayoutChoice,
  maxModules: number,
  blockCount: number,
): LayoutSpec {
  if (choice !== "auto") {
    return layoutForMode(choice, maxModules);
  }

  const candidates = MODES.map((mode) => {
    const spec = layoutForMode(mode, maxModules);
    return {
      ...spec,
      pages: Math.ceil(blockCount / spec.perPage),
    };
  });

  const viable = candidates.filter((spec) => spec.pitchMm >= MIN_PITCH_MM);
  const pool = viable.length > 0 ? viable : candidates;
  pool.sort((a, b) => {
    if (a.pages !== b.pages) return a.pages - b.pages;
    return b.pitchMm - a.pitchMm;
  });
  return pool[0];
}

export function paginate(blocks: QrBlock[], layout: LayoutSpec): PagePlan[] {
  const pages: PagePlan[] = [];
  const totalPages = Math.max(1, Math.ceil(blocks.length / layout.perPage));
  for (let page = 0; page < totalPages; page++) {
    pages.push({
      pageNumber: page + 1,
      totalPages,
      blocks: blocks.slice(page * layout.perPage, (page + 1) * layout.perPage),
    });
  }
  return pages;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
