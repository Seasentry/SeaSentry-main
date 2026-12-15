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
