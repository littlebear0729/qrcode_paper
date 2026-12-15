import "./style.css";
import { decodePdf, type DecodeProgress } from "./decode";
import { encodeDocument } from "./encode";
import {
  WARN_PITCH_MM,
  chooseLayout,
  formatBytes,
  layoutForMode,
  paginate,
} from "./layout";
import { buildPdf } from "./pdf-export";
import type {
  DecodeResult,
  DecodedDoc,
  EccLevel,
  EncodedDocument,
  LayoutChoice,
  LayoutSpec,
  PagePlan,
} from "./types";

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少页面元素 #${id}`);
  return element as T;
}

const tabs = [...document.querySelectorAll<HTMLButtonElement>(".tab")];
const panels: Record<string, HTMLElement> = {
  encode: byId("panel-encode"),
  decode: byId("panel-decode"),
};

const textInput = byId<HTMLTextAreaElement>("text-input");
const charCount = byId("char-count");
const byteCount = byId("byte-count");
const blockHint = byId("block-hint");
const clearTextButton = byId<HTMLButtonElement>("clear-text");
const layoutSelect = byId<HTMLSelectElement>("layout");
const chunkSelect = byId<HTMLSelectElement>("chunk-size");
const eccSelect = byId<HTMLSelectElement>("ecc");
const generateButton = byId<HTMLButtonElement>("generate");
const genStatus = byId("gen-status");
const preview = byId("preview");
const emptyPreview = byId("empty-preview");
const previewSummary = byId("preview-summary");

const dropZone = byId("drop-zone");
const pdfInput = byId<HTMLInputElement>("pdf-input");
const fileInfo = byId("file-info");
const fileName = byId("file-name");
const fileMeta = byId("file-meta");
const removeFileButton = byId<HTMLButtonElement>("remove-file");
const decodeButton = byId<HTMLButtonElement>("decode");
const decodeStatus = byId("decode-status");
const resultContent = byId("result-content");
const resultSummary = byId("result-summary");

let selectedFile: File | null = null;
let lastPdfUrl: string | null = null;
let statsTimer: number | undefined;
let busy = false;

function switchTab(name: "encode" | "decode", updateHash = true): void {
  for (const tab of tabs) {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const [key, panel] of Object.entries(panels)) {
    panel.hidden = key !== name;
  }
  if (updateHash) {
    history.replaceState(null, "", name === "decode" ? "#decode" : location.pathname + location.search);
  }
}

for (const tab of tabs) {
  tab.addEventListener("click", () => switchTab(tab.dataset.tab === "decode" ? "decode" : "encode"));
}

if (location.hash === "#decode") {
  switchTab("decode", false);
}

function renderStatus(
  element: HTMLElement,
  message: string,
  kind: "info" | "success" | "warn" | "error" = "info",
  progress?: number,
  link?: { href: string; label: string; download?: string },
): void {
  element.hidden = false;
  element.className = "status" + (kind === "info" ? "" : ` is-${kind}`);
  element.replaceChildren();
  const text = document.createElement("div");
  text.textContent = message;
  element.append(text);
  if (progress !== undefined) {
    const bar = document.createElement("div");
    bar.className = "progress";
    const fill = document.createElement("span");
    fill.style.width = `${Math.max(0, Math.min(100, progress))}%`;
    bar.append(fill);
    element.append(bar);
  }
  if (link) {
    const anchor = document.createElement("a");
    anchor.href = link.href;
    if (link.download) anchor.download = link.download;
    anchor.textContent = link.label;
    element.append(anchor);
  }
}

function updateTextStats(): void {
  const text = textInput.value;
  const bytes = new TextEncoder().encode(text).byteLength;
  const chunk = Number(chunkSelect.value);
  charCount.textContent = `${text.length.toLocaleString()} 字符`;
  byteCount.textContent = formatBytes(bytes);
  if (!text) {
    blockHint.textContent = "自动分块";
    return;
  }
  const blocks = Math.max(1, Math.ceil(bytes / chunk));
  const choice = layoutSelect.value as LayoutChoice;
  if (choice === "auto") {
    blockHint.textContent = `约 ${blocks} 块 · 版式自动选择`;
  } else {
    const layout = layoutForMode(choice, 177);
    blockHint.textContent = `约 ${blocks} 块 · ${Math.ceil(blocks / layout.perPage)} 页`;
  }
}

function scheduleStats(): void {
  window.clearTimeout(statsTimer);
  statsTimer = window.setTimeout(updateTextStats, 100);
}

textInput.addEventListener("input", scheduleStats);
chunkSelect.addEventListener("change", updateTextStats);
layoutSelect.addEventListener("change", updateTextStats);
clearTextButton.addEventListener("click", () => {
  textInput.value = "";
  textInput.focus();
  updateTextStats();
});

function setGenerateBusy(value: boolean): void {
  busy = value;
  generateButton.disabled = value;
  generateButton.classList.toggle("is-busy", value);
  const label = generateButton.querySelector("span");
  if (label) label.textContent = value ? "正在生成…" : "生成并下载 PDF";
}

function makePreviewPage(
  plan: PagePlan,
  doc: EncodedDocument,
  layout: LayoutSpec,
): HTMLElement {
  const paper = document.createElement("div");
  paper.className = "paper";

  const head = document.createElement("div");
  head.className = "paper-head";
  const title = document.createElement("span");
  title.className = "paper-title";
  title.textContent = "QRCODE_PAPER";
  const pageLabel = document.createElement("span");
  pageLabel.className = "paper-page";
  pageLabel.textContent = `PAGE ${plan.pageNumber} / ${plan.totalPages}`;
  head.append(title, pageLabel);

  const meta = document.createElement("div");
  meta.className = "paper-meta";
  meta.textContent = `DOC ${doc.id} · ${doc.blocks.length} BLOCKS · ${formatBytes(doc.byteLength)} · ECC ${doc.ecc}`;

  const grid = document.createElement("div");
  grid.className = "paper-grid";
  grid.style.gridTemplateColumns = `repeat(${layout.cols}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `repeat(${layout.rows}, minmax(0, 1fr))`;

  for (const block of plan.blocks) {
    const cell = document.createElement("div");
    cell.className = "paper-cell";
    const image = document.createElement("img");
    image.src = block.png;
    image.alt = `第 ${block.index} 块二维码`;
    const label = document.createElement("span");
    label.textContent = `#${block.index}/${block.total} · ${block.chunkCrc}`;
    cell.append(image, label);
    grid.append(cell);
  }

  const foot = document.createElement("div");
  foot.className = "paper-foot";
  const first = plan.blocks[0]?.index ?? 0;
  const last = plan.blocks[plan.blocks.length - 1]?.index ?? 0;
  const left = document.createElement("span");
  left.textContent = `BLOCKS ${first}-${last} OF ${doc.blocks.length} · Scan every code.`;
  const right = document.createElement("span");
  right.textContent = `${plan.pageNumber} / ${plan.totalPages}`;
  foot.append(left, right);

  paper.append(head, meta, grid, foot);
  return paper;
}

function renderPreview(
  doc: EncodedDocument,
  pages: PagePlan[],
  layout: LayoutSpec,
): void {
  preview.replaceChildren();
  const maxPreviewPages = 8;
  for (const plan of pages.slice(0, maxPreviewPages)) {
    preview.append(makePreviewPage(plan, doc, layout));
  }
  if (pages.length > maxPreviewPages) {
    const more = document.createElement("p");
    more.className = "preview-more";
    more.textContent = `预览显示前 ${maxPreviewPages} 页；PDF 共 ${pages.length} 页。`;
    preview.append(more);
  }
  emptyPreview.hidden = pages.length > 0;
  const pitchWarning = layout.pitchMm < WARN_PITCH_MM;
  previewSummary.textContent = `${doc.blocks.length} 块 · ${pages.length} 页 · ${layout.mode.toUpperCase()} · 模块 ${layout.pitchMm.toFixed(2)} mm`;
  previewSummary.style.color = pitchWarning ? "var(--warn)" : "";
  previewSummary.style.background = pitchWarning ? "var(--warn-soft)" : "";
}

async function generate(): Promise<void> {
  if (busy) return;
  const text = textInput.value;
  if (!text) {
    renderStatus(genStatus, "请先粘贴要编码的文本。", "error");
    textInput.focus();
    return;
  }

  const chunkBytes = Number(chunkSelect.value);
  const ecc = eccSelect.value as EccLevel;
  const choice = layoutSelect.value as LayoutChoice;

  setGenerateBusy(true);
  previewSummary.textContent = "正在编码…";
  try {
    renderStatus(genStatus, "正在分块并生成二维码…", "info", 0);
    const doc = await encodeDocument(text, chunkBytes, ecc, (done, total) => {
      if (done === total || done % 5 === 0) {
        renderStatus(
          genStatus,
          `正在生成二维码 ${done} / ${total}…`,
          "info",
          (done / total) * 72,
        );
      }
    });

    const layout = chooseLayout(choice, doc.maxModules, doc.blocks.length);
    const pages = paginate(doc.blocks, layout);
    renderPreview(doc, pages, layout);

    renderStatus(genStatus, "正在写入 A4 PDF…", "info", 82);
    const bytes = await buildPdf(doc, pages, layout);
    const blob = new Blob([bytes.slice().buffer], { type: "application/pdf" });
    const filename = `qrcode_paper-${doc.id}.pdf`;

    if (lastPdfUrl) URL.revokeObjectURL(lastPdfUrl);
    lastPdfUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = lastPdfUrl;
    anchor.download = filename;
    anchor.click();

    renderStatus(
      genStatus,
      `已生成 ${pages.length} 页 · ${doc.blocks.length} 个二维码 · ${formatBytes(doc.byteLength)}。`,
      "success",
      100,
      { href: lastPdfUrl, label: "没有开始下载？点此保存 PDF", download: filename },
    );

    if (layout.pitchMm < WARN_PITCH_MM) {
      renderStatus(
        genStatus,
        `已生成 ${pages.length} 页 · ${doc.blocks.length} 个二维码。当前模块尺寸约 ${layout.pitchMm.toFixed(2)} mm，偏小；如打印后难扫，请改用 3×3 或 2×2。`,
        "warn",
        100,
        { href: lastPdfUrl, label: "保存 PDF", download: filename },
      );
    }
  } catch (error) {
    renderStatus(
      genStatus,
      error instanceof Error ? error.message : `生成失败：${String(error)}`,
      "error",
    );
    previewSummary.textContent = "生成失败";
  } finally {
    setGenerateBusy(false);
  }
}

generateButton.addEventListener("click", () => void generate());

function setDecodeBusy(value: boolean): void {
  busy = value;
  decodeButton.disabled = value || !selectedFile;
  decodeButton.classList.toggle("is-busy", value);
  const label = decodeButton.querySelector("span");
  if (label) label.textContent = value ? "正在识别…" : "开始识别";
}

function clearSelectedFile(): void {
  selectedFile = null;
  pdfInput.value = "";
  fileInfo.hidden = true;
  dropZone.hidden = false;
  decodeButton.disabled = true;
  decodeStatus.hidden = true;
}

function selectFile(file: File): void {
  if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
    renderStatus(decodeStatus, "请选择 PDF 文件。", "error");
    return;
  }
  if (file.size === 0) {
    renderStatus(decodeStatus, "这个文件是空的。", "error");
    return;
  }
  if (file.size > 120 * 1024 * 1024) {
    renderStatus(decodeStatus, "PDF 超过 120 MB，请拆分后再试。", "error");
    return;
  }
  selectedFile = file;
  fileName.textContent = file.name;
  fileMeta.textContent = formatBytes(file.size);
  fileInfo.hidden = false;
  dropZone.hidden = true;
  decodeButton.disabled = false;
  decodeStatus.hidden = true;
  resultSummary.textContent = "待识别";
  resultContent.replaceChildren(emptyResult("已选择文件，点击“开始识别”。"));
}

function emptyResult(message: string): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "empty-state";
  const glyph = document.createElement("span");
  glyph.className = "empty-glyph";
  glyph.textContent = "⌁";
  const line = document.createElement("p");
  line.textContent = message;
  const sub = document.createElement("p");
  sub.className = "muted";
  sub.textContent = "识别后会按二维码里的序号自动拼回原文";
  wrapper.append(glyph, line, sub);
  return wrapper;
}

dropZone.addEventListener("click", () => pdfInput.click());
dropZone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    pdfInput.click();
  }
});
pdfInput.addEventListener("change", () => {
  const file = pdfInput.files?.[0];
  if (file) selectFile(file);
});

for (const eventName of ["dragenter", "dragover"]) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add("is-dragging");
  });
}
for (const eventName of ["dragleave", "drop"]) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove("is-dragging");
  });
}
dropZone.addEventListener("drop", (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (file) selectFile(file);
});

removeFileButton.addEventListener("click", clearSelectedFile);

function decodeProgressText(progress: DecodeProgress): string {
  return `正在扫描第 ${progress.page} / ${progress.totalPages} 页 · 本页 ${progress.foundOnPage} 个二维码 · 累计 ${progress.totalFound} 个`;
}

function makeScanLog(result: DecodeResult): HTMLDetailsElement {
  const details = document.createElement("details");
  details.className = "scan-log";
  const summary = document.createElement("summary");
  summary.textContent = `扫描日志 · ${result.pageCount} 页 · 找到 ${result.totalQrFound} 个二维码`;
  const table = document.createElement("table");
  table.className = "scan-table";
  const headRow = document.createElement("tr");
  for (const label of ["页", "找到", "重试"]) {
    const th = document.createElement("th");
    th.textContent = label;
    headRow.append(th);
  }
  table.append(headRow);
  for (const page of result.pages) {
    const row = document.createElement("tr");
    const pageCell = document.createElement("td");
    pageCell.textContent = String(page.page);
    const foundCell = document.createElement("td");
    foundCell.textContent = String(page.found);
    const retryCell = document.createElement("td");
    retryCell.textContent = page.retried ? "是" : "—";
    row.append(pageCell, foundCell, retryCell);
    table.append(row);
  }
  details.append(summary, table);
  return details;
}

async function copyToClipboard(text: string, button: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    document.execCommand("copy");
    helper.remove();
  }
  const original = button.textContent;
  button.textContent = "已复制";
  window.setTimeout(() => {
    button.textContent = original;
  }, 1400);
}

function downloadText(text: string, docId: string): void {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `qrcode_paper-restored-${docId}.txt`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function makeDocResult(doc: DecodedDoc): HTMLElement {
  const card = document.createElement("article");
  card.className = "doc-result";
  if (doc.status === "incomplete") card.classList.add("is-warn");
  if (doc.status === "corrupt") card.classList.add("is-bad");

  const head = document.createElement("div");
  head.className = "doc-result-head";
  const dot = document.createElement("span");
  dot.className = "status-dot";
  const title = document.createElement("span");
  title.className = "doc-title";
  title.textContent =
    doc.status === "complete"
      ? "还原成功"
      : doc.status === "incomplete"
        ? "缺少分块"
        : "校验失败";
  const sub = document.createElement("span");
  sub.className = "doc-sub";
  const found = doc.expectedTotal - doc.missing.length;
  sub.textContent = `DOC ${doc.docId} · ${found}/${doc.expectedTotal} 块 · ${formatBytes(doc.byteLength)}`;

  head.append(dot, title, sub);

  if (doc.status === "complete" && doc.text !== null) {
    const actions = document.createElement("div");
    actions.className = "doc-actions";
    const copy = document.createElement("button");
    copy.className = "ghost small";
    copy.type = "button";
    copy.textContent = "复制文本";
    copy.addEventListener("click", () => void copyToClipboard(doc.text ?? "", copy));
    const download = document.createElement("button");
    download.className = "ghost small";
    download.type = "button";
    download.textContent = "下载 .txt";
    download.addEventListener("click", () => downloadText(doc.text ?? "", doc.docId));
    actions.append(copy, download);
    head.append(actions);
  }

  const body = document.createElement("div");
  body.className = "doc-body";

  if (doc.status === "complete" && doc.text !== null) {
    const output = document.createElement("textarea");
    output.readOnly = true;
    output.value = doc.text;
    output.spellcheck = false;
    output.setAttribute("aria-label", "还原的文本");
    body.append(output);
  } else {
    if (doc.status === "incomplete") {
      const alert = document.createElement("div");
      alert.className = "alert warn";
      alert.textContent = `缺少 ${doc.missing.length} 个分块，暂时无法还原完整文本。`;
      body.append(alert);
      if (doc.missing.length > 0) {
        const list = document.createElement("div");
        list.className = "badge-list";
        for (const index of doc.missing.slice(0, 80)) {
          const code = document.createElement("code");
          code.textContent = `#${index}`;
          list.append(code);
        }
        if (doc.missing.length > 80) {
          const more = document.createElement("code");
          more.textContent = `… +${doc.missing.length - 80}`;
          list.append(more);
        }
        body.append(list);
      }
    } else {
      const alert = document.createElement("div");
      alert.className = "alert bad";
      alert.textContent = "二维码数据校验失败，可能混入了其他文档、重复块内容不一致，或扫描结果损坏。";
      body.append(alert);
    }

    const details: string[] = [];
    if (doc.corruptChunks.length) {
      details.push(`块 CRC 错误：${doc.corruptChunks.map((n) => `#${n}`).join("、")}`);
    }
    if (doc.conflictingChunks.length) {
      details.push(`同序号内容冲突：${doc.conflictingChunks.map((n) => `#${n}`).join("、")}`);
    }
    if (doc.missing.length === 0 && !doc.fullCrcOk) details.push("全文 CRC 不匹配");
    if (doc.missing.length === 0 && !doc.lengthOk) details.push("全文长度不匹配");
    if (details.length) {
      const note = document.createElement("p");
      note.className = "fine-print";
      note.textContent = details.join("；");
      body.append(note);
    }
  }

  const pagesNote = document.createElement("p");
  pagesNote.className = "fine-print";
  pagesNote.textContent = `出现在第 ${doc.pages.join("、")} 页。`;
  body.append(pagesNote);
  card.append(head, body);
  return card;
}

function renderDecodeResult(result: DecodeResult): void {
  resultContent.replaceChildren();
  if (result.docs.length === 0) {
    const alert = document.createElement("div");
    alert.className = "alert warn";
    alert.textContent =
      "没有识别到本工具生成的二维码。请确认 PDF 清晰、页面完整，或尝试重新导出扫描件。";
    resultContent.append(alert, makeScanLog(result));
    resultSummary.textContent = "未找到二维码";
    return;
  }

  const complete = result.docs.filter((doc) => doc.status === "complete");
  resultSummary.textContent =
    complete.length === result.docs.length
      ? `完成 · ${complete.length} 个文档`
      : `${result.docs.length} 个文档 · ${complete.length} 个完整`;

  for (const doc of result.docs) {
    resultContent.append(makeDocResult(doc));
  }
  resultContent.append(makeScanLog(result));
}

async function startDecode(): Promise<void> {
  if (!selectedFile || busy) return;
  setDecodeBusy(true);
  resultContent.replaceChildren(emptyResult("正在扫描 PDF…"));
  resultSummary.textContent = "识别中";
  renderStatus(decodeStatus, "准备打开 PDF…", "info", 0);

  try {
    const result = await decodePdf(selectedFile, (progress) => {
      renderStatus(
        decodeStatus,
        decodeProgressText(progress),
        "info",
        (progress.page / progress.totalPages) * 100,
      );
    });
    renderDecodeResult(result);

    const complete = result.docs.filter((doc) => doc.status === "complete").length;
    if (result.docs.length === 0) {
      renderStatus(decodeStatus, "扫描完毕，但没有找到本工具生成的二维码。", "warn", 100);
    } else if (complete === result.docs.length) {
      renderStatus(
        decodeStatus,
        `完成：${complete} 个文档已完整还原，共 ${result.totalQrFound} 个二维码。`,
        "success",
        100,
      );
    } else {
      renderStatus(
        decodeStatus,
        `扫描完毕：${complete}/${result.docs.length} 个文档完整，其余缺块或校验失败。`,
        "warn",
        100,
      );
    }
  } catch (error) {
    renderStatus(
      decodeStatus,
      error instanceof Error ? error.message : `识别失败：${String(error)}`,
      "error",
    );
    resultContent.replaceChildren(emptyResult("识别失败，请查看左侧错误信息。"));
    resultSummary.textContent = "失败";
  } finally {
    setDecodeBusy(false);
  }
}

decodeButton.addEventListener("click", () => void startDecode());

updateTextStats();
