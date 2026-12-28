import PDFDocument from 'pdfkit';

export type PdfTable = {
  title: string;
  subtitle: string;
  columns: string[];
  rows: (string | number | null)[][];
};

// A plain landscape table that repeats its header on every page
export function renderTablePdf(table: PdfTable, fontPath?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 30,
      info: { Title: table.title },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    let regular = 'Helvetica';
    let bold = 'Helvetica-Bold';
    if (fontPath) {
      doc.registerFont('custom', fontPath);
      regular = 'custom';
      bold = 'custom';
    }

    const left = 30;
    const usable = doc.page.width - 60;
    const bottom = doc.page.height - 40;
    const rowHeight = 16;

    // Column widths follow the longest value in each column (within limits)
    const lengths = table.columns.map((name, i) =>
      Math.min(
        28,
        Math.max(name.length, 4, ...table.rows.slice(0, 200).map((r) => String(r[i] ?? '').length)),
      ),
    );
    const total = lengths.reduce((sum, n) => sum + n, 0);
    const widths = lengths.map((n) => (n / total) * usable);
    const widthOf = (i: number) => widths[i] ?? 60;

    const drawHeader = (y: number) => {
      doc.rect(left, y, usable, rowHeight + 2).fill('#eeeeee');
      doc.fillColor('#000000').font(bold).fontSize(8);
      let x = left;
      table.columns.forEach((name, i) => {
        doc.text(name, x + 3, y + 5, { width: widthOf(i) - 6, lineBreak: false, ellipsis: true });
        x += widthOf(i);
      });
      doc.font(regular).fillColor('#222222');
      return y + rowHeight + 2;
    };

    doc.font(bold).fontSize(16).fillColor('#111111').text(table.title, left, 30);
    doc.font(regular).fontSize(9).fillColor('#666666').text(table.subtitle, left, 52);
    let y = drawHeader(72);
    doc.fontSize(8);

    for (const row of table.rows) {
      if (y + rowHeight > bottom) {
        doc.addPage();
        y = drawHeader(30);
        doc.fontSize(8);
      }
      let x = left;
      row.forEach((value, i) => {
        doc.text(String(value ?? ''), x + 3, y + 4, {
          width: widthOf(i) - 6,
          lineBreak: false,
          ellipsis: true,
        });
        x += widthOf(i);
      });
      y += rowHeight;
    }
    doc.end();
  });
}
