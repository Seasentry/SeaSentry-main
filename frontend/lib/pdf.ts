// ============================================================
// Shared PDF writer. Embeds the local IBM Plex Sans files so
// Azerbaijani letters (ə, ğ, ı, ş, ç, ö, ü, İ) render correctly —
// jsPDF's built-in Helvetica has no glyphs for most of them.
// ============================================================

import { jsPDF } from "jspdf";

const FONT = "IBMPlexSans";
let fontsPromise: Promise<{ regular: string; semibold: string }> | null = null;

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function loadFonts() {
  fontsPromise ??= Promise.all(
    ["/fonts/IBMPlexSans-Regular.ttf", "/fonts/IBMPlexSans-SemiBold.ttf"].map(async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Font ${url} failed (${res.status})`);
      return toBase64(await res.arrayBuffer());
    })
  )
    .then(([regular, semibold]) => ({ regular, semibold }))
    .catch((error) => {
      fontsPromise = null;
      throw error;
    });
  return fontsPromise;
}

const MARGIN = 16;
const WIDTH = 210 - MARGIN * 2;
const BOTTOM = 280;

export type Figure = { dataUrl: string; caption: string; detail?: string };
export type FormCell = { label: string; value: string; priority?: boolean };

export type PdfWriter = {
  doc: jsPDF;
  title: (text: string, subtitle?: string) => void;
  /** `keepWith` reserves room after the heading so a block is not orphaned from it. */
  heading: (text: string, keepWith?: number) => void;
  /** Label and value on one line, wrapping the value. */
  field: (label: string, value: string) => void;
  paragraph: (text: string, size?: number, muted?: boolean) => void;
  image: (base64Png: string, caption: string, sizeMm?: number) => void;
  gap: (mm: number) => void;
  /** Filled title bar with a right-aligned reference. */
  banner: (left: string, right: string) => void;
  /** Boxed grid of label/value cells (document control). */
  docControl: (cells: [string, string][]) => void;
  /** Two-column form row; `priority` cells carry a marker: fill these first. */
  formRow: (left: FormCell, right?: FormCell) => void;
  /** Picture from a data URL, scaled to `widthMm`, with a caption (and a second line). */
  figure: (dataUrl: string, widthMm: number, caption: string, detail?: string) => void;
  /** Two pictures side by side, each with a caption and a detail line. */
  figurePair: (left: Figure | null, right: Figure | null, noteLeft: string, noteRight: string) => void;
  /** Metric tiles in one row: a large value over a small label. */
  tiles: (items: { label: string; value: string }[]) => void;
  /** Table with a shaded header row; rows wrap. */
  table: (headers: readonly string[], rows: string[][], widths: number[]) => void;
  /** Starts a new page. */
  pageBreak: () => void;
  /** A labelled empty line for a person to complete by hand. */
  blank: (label: string, lines?: number) => void;
  /** Signature blocks side by side: one column per role. */
  signoff: (roles: string[], fields: string[]) => void;
  save: (fileName: string, footer: string) => void;
};

export async function createPdf(): Promise<PdfWriter> {
  const fonts = await loadFonts();
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  doc.addFileToVFS(`${FONT}-Regular.ttf`, fonts.regular);
  doc.addFont(`${FONT}-Regular.ttf`, FONT, "normal");
  doc.addFileToVFS(`${FONT}-SemiBold.ttf`, fonts.semibold);
  doc.addFont(`${FONT}-SemiBold.ttf`, FONT, "bold");
  doc.setFont(FONT, "normal");
  doc.setTextColor(22, 49, 71);

  let y = 20;
  const ensure = (needed: number) => {
    if (y + needed > BOTTOM) {
      doc.addPage();
      y = 20;
    }
  };
  const text = (value: string, size: number, bold: boolean, color: [number, number, number] = [22, 49, 71]) => {
    doc.setFont(FONT, bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(value, WIDTH) as string[];
    const lineHeight = size * 0.45;
    lines.forEach((line) => {
      ensure(lineHeight);
      doc.text(line, MARGIN, y);
      y += lineHeight;
    });
  };

  return {
    doc,
    title: (value, subtitle) => {
      text(value, 18, true);
      if (subtitle) {
        y += 1;
        text(subtitle, 10, false, [82, 103, 120]);
      }
      y += 3;
      doc.setDrawColor(214, 226, 232);
      doc.line(MARGIN, y, MARGIN + WIDTH, y);
      y += 7;
    },
    heading: (value, keepWith = 0) => {
      ensure(16 + keepWith);
      y += 3;
      text(value, 13, true, [8, 127, 122]);
      y += 1.5;
    },
    field: (label, value) => {
      ensure(7);
      doc.setFont(FONT, "bold");
      doc.setFontSize(10);
      doc.setTextColor(82, 103, 120);
      doc.text(label, MARGIN, y);
      doc.setFont(FONT, "normal");
      doc.setTextColor(22, 49, 71);
      const lines = doc.splitTextToSize(value || "—", WIDTH - 58) as string[];
      lines.forEach((line, i) => {
        if (i > 0) ensure(5);
        doc.text(line, MARGIN + 58, y);
        y += 5;
      });
      y += 0.8;
    },
    paragraph: (value, size = 10, muted = false) => {
      text(value, size, false, muted ? [82, 103, 120] : [22, 49, 71]);
      y += 1.5;
    },
    image: (base64Png, caption, sizeMm = 80) => {
      ensure(sizeMm + 8);
      try {
        doc.addImage(`data:image/png;base64,${base64Png}`, "PNG", MARGIN, y, sizeMm, sizeMm);
        y += sizeMm + 4;
        text(caption, 8, false, [82, 103, 120]);
        y += 2;
      } catch {
        text(`[${caption}]`, 9, false, [82, 103, 120]);
      }
    },
    gap: (mm) => { y += mm; },
    banner: (left, right) => {
      ensure(14);
      doc.setFillColor(8, 127, 122);
      doc.rect(MARGIN, y - 5, WIDTH, 11, "F");
      doc.setFont(FONT, "bold");
      doc.setFontSize(12);
      doc.setTextColor(255, 255, 255);
      doc.text(left, MARGIN + 3, y + 2);
      doc.setFont(FONT, "normal");
      doc.setFontSize(9);
      doc.text(right, MARGIN + WIDTH - 3, y + 2, { align: "right" });
      y += 12;
    },
    docControl: (cells) => {
      const colW = WIDTH / 2;
      const rowsNeeded = Math.ceil(cells.length / 2);
      ensure(rowsNeeded * 11 + 4);
      doc.setDrawColor(190, 208, 216);
      doc.rect(MARGIN, y - 4, WIDTH, rowsNeeded * 11 + 1);
      cells.forEach(([label, value], i) => {
        const x = MARGIN + (i % 2) * colW + 3;
        const top = y + Math.floor(i / 2) * 11;
        doc.setFont(FONT, "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(82, 103, 120);
        doc.text(label.toUpperCase(), x, top);
        doc.setFont(FONT, "bold");
        doc.setFontSize(9.5);
        doc.setTextColor(22, 49, 71);
        doc.text((doc.splitTextToSize(value || "—", colW - 6) as string[])[0], x, top + 4.5);
      });
      y += rowsNeeded * 11 + 3;
    },
    formRow: (left, right) => {
      const colW = WIDTH / 2 - 2;
      const measure = (cell?: FormCell) => (cell ? (doc.splitTextToSize(cell.value || "—", colW - 4) as string[]).length : 0);
      const lines = Math.max(measure(left), measure(right), 1);
      const height = 6 + lines * 4.6;
      ensure(height + 1);
      [left, right].forEach((cell, i) => {
        if (!cell) return;
        const x = MARGIN + i * (colW + 4);
        doc.setFont(FONT, "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(82, 103, 120);
        doc.text(`${cell.priority ? "* " : ""}${cell.label}`.toUpperCase(), x + 2, y);
        doc.setFont(FONT, "normal");
        doc.setFontSize(10);
        doc.setTextColor(22, 49, 71);
        (doc.splitTextToSize(cell.value || "—", colW - 4) as string[]).forEach((line, n) => doc.text(line, x + 2, y + 4.6 + n * 4.6));
        doc.setDrawColor(214, 226, 232);
        doc.line(x, y + height - 3.2, x + colW, y + height - 3.2);
      });
      y += height;
    },
    figure: (dataUrl, widthMm, caption, detail) => {
      const props = doc.getImageProperties(dataUrl);
      const heightMm = (widthMm * props.height) / props.width;
      ensure(heightMm + 14);
      doc.addImage(dataUrl, props.fileType, MARGIN, y, widthMm, heightMm);
      y += heightMm + 4;
      text(caption, 8.5, true, [22, 49, 71]);
      if (detail) text(detail, 8, false, [82, 103, 120]);
      y += 2;
    },
    figurePair: (left, right, noteLeft, noteRight) => {
      const colW = WIDTH / 2 - 2;
      const maxH = 84;
      // Each picture is scaled to fit its column and the height cap, keeping its aspect ratio.
      const sizes = [left, right].map((f) => {
        if (!f) return { w: colW, h: 0 };
        const props = doc.getImageProperties(f.dataUrl);
        const scale = Math.min(colW / props.width, maxH / props.height);
        return { w: props.width * scale, h: props.height * scale };
      });
      const imgH = Math.max(...sizes.map((s) => s.h), 40);
      ensure(imgH + 26);
      let tallest = 0;
      [left, right].forEach((fig, i) => {
        const x = MARGIN + i * (colW + 4);
        if (!fig) {
          doc.setDrawColor(190, 208, 216);
          doc.rect(x, y, colW, imgH);
          doc.setFont(FONT, "normal");
          doc.setFontSize(8.5);
          doc.setTextColor(82, 103, 120);
          (doc.splitTextToSize(i === 0 ? noteLeft : noteRight, colW - 8) as string[]).forEach((line, n) => doc.text(line, x + 4, y + 8 + n * 4));
          return;
        }
        const props = doc.getImageProperties(fig.dataUrl);
        doc.addImage(fig.dataUrl, props.fileType, x, y, sizes[i].w, sizes[i].h);
        doc.setFont(FONT, "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(22, 49, 71);
        const lines = doc.splitTextToSize(fig.caption, colW) as string[];
        lines.forEach((line, n) => doc.text(line, x, y + sizes[i].h + 4 + n * 3.8));
        doc.setFont(FONT, "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(82, 103, 120);
        const detail = doc.splitTextToSize(fig.detail ?? "", colW) as string[];
        detail.forEach((line, n) => doc.text(line, x, y + sizes[i].h + 4 + lines.length * 3.8 + n * 3.4));
        tallest = Math.max(tallest, sizes[i].h + 4 + lines.length * 3.8 + detail.length * 3.4);
      });
      y += Math.max(tallest, imgH) + 6;
    },
    tiles: (items) => {
      const gap = 3;
      const w = (WIDTH - gap * (items.length - 1)) / items.length;
      ensure(24);
      items.forEach((item, i) => {
        const x = MARGIN + i * (w + gap);
        doc.setFillColor(238, 246, 247);
        doc.roundedRect(x, y - 4, w, 19, 1.5, 1.5, "F");
        doc.setFont(FONT, "bold");
        doc.setFontSize(11.5);
        doc.setTextColor(8, 127, 122);
        doc.text((doc.splitTextToSize(item.value, w - 4) as string[])[0], x + 3, y + 3.5);
        doc.setFont(FONT, "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(82, 103, 120);
        doc.text((doc.splitTextToSize(item.label.toUpperCase(), w - 4) as string[])[0], x + 3, y + 10);
      });
      y += 22;
    },
    table: (headers, rows, widths) => {
      const total = widths.reduce((a, b) => a + b, 0);
      const scale = WIDTH / total;
      const cols = widths.map((x) => x * scale);
      const drawRow = (cells: readonly string[], header: boolean) => {
        doc.setFont(FONT, header ? "bold" : "normal");
        doc.setFontSize(8.5);
        const lines = cells.map((c, i) => doc.splitTextToSize(c, cols[i] - 3) as string[]);
        const rowH = Math.max(...lines.map((l) => l.length)) * 3.9 + 2.6;
        ensure(rowH + 1);
        if (header) {
          doc.setFillColor(8, 127, 122);
          doc.rect(MARGIN, y - 3.6, WIDTH, rowH, "F");
        } else {
          doc.setDrawColor(214, 226, 232);
          doc.line(MARGIN, y - 3.6 + rowH, MARGIN + WIDTH, y - 3.6 + rowH);
        }
        if (header) doc.setTextColor(255, 255, 255);
        else doc.setTextColor(22, 49, 71);
        let x = MARGIN;
        lines.forEach((cellLines, i) => {
          cellLines.forEach((line, n) => doc.text(line, x + 1.5, y + n * 3.9));
          x += cols[i];
        });
        y += rowH;
      };
      drawRow(headers, true);
      rows.forEach((row) => drawRow(row, false));
      y += 2;
    },
    pageBreak: () => {
      doc.addPage();
      y = 20;
    },
    blank: (label, lines = 1) => {
      const height = 5 + lines * 6.5;
      ensure(height);
      doc.setFont(FONT, "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(82, 103, 120);
      doc.text(label, MARGIN, y);
      doc.setDrawColor(190, 208, 216);
      for (let n = 1; n <= lines; n++) doc.line(MARGIN, y + n * 6.5, MARGIN + WIDTH, y + n * 6.5);
      y += height;
    },
    signoff: (roles, fields) => {
      const colW = WIDTH / roles.length;
      const height = 10 + fields.length * 9;
      ensure(height + 4);
      roles.forEach((role, i) => {
        const x = MARGIN + i * colW;
        doc.setFont(FONT, "bold");
        doc.setFontSize(9.5);
        doc.setTextColor(8, 127, 122);
        doc.text(role, x, y);
        fields.forEach((field, n) => {
          const lineY = y + 9 + n * 9;
          doc.setDrawColor(150, 172, 184);
          doc.line(x, lineY, x + colW - 5, lineY);
          doc.setFont(FONT, "normal");
          doc.setFontSize(7.5);
          doc.setTextColor(82, 103, 120);
          doc.text(field, x, lineY + 3.2);
        });
      });
      y += height + 2;
    },
    save: (fileName, footer) => {
      const pages = doc.getNumberOfPages();
      for (let p = 1; p <= pages; p++) {
        doc.setPage(p);
        doc.setFont(FONT, "normal");
        doc.setFontSize(8);
        doc.setTextColor(82, 103, 120);
        doc.text(doc.splitTextToSize(footer, WIDTH - 20) as string[], MARGIN, 289);
        doc.text(`${p}/${pages}`, MARGIN + WIDTH, 289, { align: "right" });
      }
      doc.save(fileName);
    },
  };
}
