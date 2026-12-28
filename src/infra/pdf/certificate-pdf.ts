import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import sharp from 'sharp';

export type CertificatePdfContent = {
  heading: string;
  learnerName: string;
  bodyText: string;
  courseTitle: string;
  organizationName: string;
  signatoryName: string | null;
  signatoryTitle: string | null;
  accentColor: string;
  verificationId: string;
  issuedDate: string;
  expiresDate: string | null;
};

type Options = {
  verificationUrl: string;
  logo?: Buffer | null;
  revoked?: boolean;
  fontPath?: string;
};

// A4 landscape certificate with the organization's logo, a QR code that opens the
// verification page, and a diagonal REVOKED mark when the certificate is no longer valid
export async function renderCertificatePdf(
  content: CertificatePdfContent,
  options: Options,
): Promise<Buffer> {
  const qr = await QRCode.toBuffer(options.verificationUrl, { margin: 1, width: 220 });
  // PDFKit can't embed WebP, so logos are converted to PNG
  const logo = options.logo
    ? await sharp(options.logo)
        .resize({ height: 90, fit: 'inside' })
        .png()
        .toBuffer()
        .catch(() => null)
    : null;

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 0,
      info: {
        Title: `${content.heading}: ${content.learnerName}`,
        Author: content.organizationName,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    let regular = 'Helvetica';
    let bold = 'Helvetica-Bold';
    if (options.fontPath) {
      doc.registerFont('custom', options.fontPath);
      regular = 'custom';
      bold = 'custom';
    }

    const { width: W, height: H } = doc.page;
    const accent = content.accentColor;

    doc
      .lineWidth(6)
      .strokeColor(accent)
      .rect(24, 24, W - 48, H - 48)
      .stroke();
    doc
      .lineWidth(1)
      .rect(38, 38, W - 76, H - 76)
      .stroke();

    if (logo) doc.image(logo, (W - 240) / 2, 58, { fit: [240, 70], align: 'center' });

    doc
      .font(bold)
      .fontSize(34)
      .fillColor(accent)
      .text(content.heading, 0, 150, { width: W, align: 'center' });
    doc
      .font(regular)
      .fontSize(14)
      .fillColor('#555555')
      .text('This certifies that', 0, 205, { width: W, align: 'center' });
    doc
      .font(bold)
      .fontSize(38)
      .fillColor('#111111')
      .text(content.learnerName, 60, 228, { width: W - 120, align: 'center' });

    doc
      .font(regular)
      .fontSize(16)
      .fillColor('#333333')
      .text(content.bodyText, 110, 292, {
        width: W - 220,
        align: 'center',
        lineGap: 4,
      });
    doc.moveDown(0.8);
    doc
      .font(bold)
      .fontSize(24)
      .fillColor(accent)
      .text(content.courseTitle, 80, doc.y, {
        width: W - 160,
        align: 'center',
      });

    // Signature, bottom left
    if (content.signatoryName) {
      doc.lineWidth(1).strokeColor('#999999').moveTo(110, 470).lineTo(320, 470).stroke();
      doc
        .font(bold)
        .fontSize(12)
        .fillColor('#222222')
        .text(content.signatoryName, 110, 477, { width: 210, align: 'center' });
      if (content.signatoryTitle) {
        doc
          .font(regular)
          .fontSize(10)
          .fillColor('#666666')
          .text(content.signatoryTitle, 110, 493, { width: 210, align: 'center' });
      }
    }

    // Verification, bottom right
    doc.image(qr, W - 200, 440, { width: 84 });
    doc.font(regular).fontSize(9).fillColor('#555555');
    doc.text('Scan or visit the link to verify', W - 260, 528, { width: 204, align: 'right' });
    doc.text(`ID ${content.verificationId}`, W - 260, 541, { width: 204, align: 'right' });

    // Dates, bottom centre
    doc.font(regular).fontSize(10).fillColor('#555555');
    doc.text(
      `Issued ${content.issuedDate}${content.expiresDate ? `  |  Valid until ${content.expiresDate}` : ''}`,
      0,
      541,
      {
        width: W,
        align: 'center',
      },
    );
    doc.text(content.organizationName, 0, 527, { width: W, align: 'center' });

    if (options.revoked) {
      doc.save();
      doc.rotate(-28, { origin: [W / 2, H / 2] });
      doc.font(bold).fontSize(120).fillColor('#cc0000').fillOpacity(0.22);
      doc.text('REVOKED', 0, H / 2 - 70, { width: W, align: 'center' });
      doc.restore();
    }

    doc.end();
  });
}
