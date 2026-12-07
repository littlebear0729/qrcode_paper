import { PDFDocument, StandardFonts, rgb, type PDFImage } from "pdf-lib";
import {
  FOOTER_MM,
  GRID_TOP_MM,
  MARGIN_MM,
  PAGE_H_MM,
  PAGE_W_MM,
  formatBytes,
} from "./layout";
import type { EncodedDocument, LayoutSpec, PagePlan } from "./types";

const PT_PER_MM = 72 / 25.4;
const GRAY = { r: 0.42, g: 0.45, b: 0.5 };
const INK = { r: 0.09, g: 0.11, b: 0.13 };
const RULE = { r: 0.86, g: 0.88, b: 0.9 };

function mm(value: number): number {
  return value * PT_PER_MM;
}

export async function buildPdf(
  doc: EncodedDocument,
  pages: PagePlan[],
  layout: LayoutSpec,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`QR A4 Transfer ${doc.id}`);
  pdf.setSubject("Chunked QR code transfer sheet");
  pdf.setCreator("QR A4 Transfer");
  pdf.setProducer("QR A4 Transfer (local browser)");
  pdf.setCreationDate(new Date());

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageW = mm(PAGE_W_MM);
  const pageH = mm(PAGE_H_MM);

  for (const plan of pages) {
    const page = pdf.addPage([pageW, pageH]);
    const top = (mmFromTop: number) => pageH - mm(mmFromTop);

    page.drawText("QR A4 TRANSFER", {
      x: mm(MARGIN_MM),
      y: top(15.6),
      size: 13,
      font: bold,
      color: rgb(INK.r, INK.g, INK.b),
    });
    const pageLabel = `PAGE ${plan.pageNumber} / ${plan.totalPages}`;
    page.drawText(pageLabel, {
      x: pageW - mm(MARGIN_MM) - font.widthOfTextAtSize(pageLabel, 9),
      y: top(15.2),
      size: 9,
      font,
      color: rgb(GRAY.r, GRAY.g, GRAY.b),
    });

    const meta = `DOC ${doc.id}  /  ${doc.blocks.length} BLOCKS  /  ${formatBytes(
      doc.byteLength,
    )}  /  ECC ${doc.ecc}`;
    page.drawText(meta, {
      x: mm(MARGIN_MM),
      y: top(22.2),
      size: 7.5,
      font,
      color: rgb(GRAY.r, GRAY.g, GRAY.b),
    });

    page.drawLine({
      start: { x: mm(MARGIN_MM), y: top(25.6) },
      end: { x: pageW - mm(MARGIN_MM), y: top(25.6) },
      thickness: 0.6,
      color: rgb(RULE.r, RULE.g, RULE.b),
    });

    const imageByBlock = new Map<number, PDFImage>();
    for (const block of plan.blocks) {
      const image = await pdf.embedPng(block.png);
      imageByBlock.set(block.index, image);
    }

    const contentH = layout.qrMm + 1 + 5;
    plan.blocks.forEach((block, position) => {
      const col = position % layout.cols;
      const row = Math.floor(position / layout.cols);
      const cellX = MARGIN_MM + col * layout.cellWMm;
      const cellY = GRID_TOP_MM + row * layout.cellHMm;
      const qrX = cellX + (layout.cellWMm - layout.qrMm) / 2;
      const qrY = cellY + (layout.cellHMm - contentH) / 2;
      const image = imageByBlock.get(block.index);
      if (!image) return;

      page.drawImage(image, {
        x: mm(qrX),
        y: top(qrY + layout.qrMm),
        width: mm(layout.qrMm),
        height: mm(layout.qrMm),
      });

      const label = `#${block.index}/${block.total}  /  ${block.chunkCrc}`;
      const labelSize = 6.5;
      const labelWidth = font.widthOfTextAtSize(label, labelSize);
      page.drawText(label, {
        x: mm(qrX + (layout.qrMm - labelWidth / PT_PER_MM) / 2),
        y: top(qrY + layout.qrMm + 4.1),
        size: labelSize,
        font,
        color: rgb(GRAY.r, GRAY.g, GRAY.b),
      });
    });

    const first = plan.blocks[0]?.index ?? 0;
    const last = plan.blocks[plan.blocks.length - 1]?.index ?? 0;
    const footer = `BLOCKS ${first}-${last} OF ${doc.blocks.length}  /  Scan every code; order is restored automatically.`;
    page.drawText(footer, {
      x: mm(MARGIN_MM),
      y: top(PAGE_H_MM - FOOTER_MM - 1.2),
      size: 6.5,
      font,
      color: rgb(GRAY.r, GRAY.g, GRAY.b),
    });
    page.drawText(`${plan.pageNumber} / ${plan.totalPages}`, {
      x: pageW - mm(MARGIN_MM) - font.widthOfTextAtSize(`${plan.pageNumber} / ${plan.totalPages}`, 6.5),
      y: top(PAGE_H_MM - FOOTER_MM - 1.2),
      size: 6.5,
      font,
      color: rgb(GRAY.r, GRAY.g, GRAY.b),
    });
  }

  return pdf.save();
}
