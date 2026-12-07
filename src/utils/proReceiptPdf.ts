import { jsPDF } from 'jspdf';
import type {
  MasterPlatformSettings,
  ProUpgradeRequest,
  SchoolAccount,
} from '../types/evoting';
import { loadPdfLogoImage, type PdfLogoImage } from './pdfReport';
import { formatCurrencyIdr, getDefaultAppIdentity } from './subscriptionLogic';

export function buildProReceiptPdfDocument(params: {
  request: ProUpgradeRequest;
  school?: SchoolAccount | null;
  masterSettings?: Partial<MasterPlatformSettings> | null;
  logoImage?: PdfLogoImage | null;
  signatureImage?: PdfLogoImage | null;
}): jsPDF {
  const { request, school, masterSettings, logoImage, signatureImage } = params;
  const { appName } = getDefaultAppIdentity(masterSettings);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 18;
  const contentWidth = pageWidth - margin * 2;

  // Institutional header bar
  doc.setFillColor(15, 30, 61);
  doc.rect(0, 0, pageWidth, 42, 'F');
  doc.setFillColor(217, 119, 6);
  doc.rect(0, 41, pageWidth, 1.4, 'F');

  let textX = margin;
  if (logoImage?.dataUrl) {
    const boxSize = 24;
    const boxX = margin;
    const boxY = 8.5;
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(boxX, boxY, boxSize, boxSize, 2.5, 2.5, 'F');

    const innerMax = 20;
    const aspect =
      logoImage.width > 0 && logoImage.height > 0 ? logoImage.width / logoImage.height : 1;
    const drawW = aspect >= 1 ? innerMax : innerMax * aspect;
    const drawH = aspect >= 1 ? innerMax / aspect : innerMax;
    doc.addImage(
      logoImage.dataUrl,
      logoImage.format,
      boxX + (boxSize - drawW) / 2,
      boxY + (boxSize - drawH) / 2,
      drawW,
      drawH,
      undefined,
      'FAST'
    );
    textX = margin + boxSize + 6;
  }

  const maxHeaderW = pageWidth - margin - textX;
  doc.setTextColor(251, 191, 36);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('STRUK PEMBAYARAN & VERIFIKASI MODE PRO', textX, 14.5, { maxWidth: maxHeaderW });

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.text(doc.splitTextToSize(appName, maxHeaderW)[0] || appName, textX, 23);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(226, 232, 240);
  doc.text('Dokumen Sah Aktivasi Layanan E-Voting OSIS Multi-Sekolah', textX, 31, {
    maxWidth: maxHeaderW,
  });

  // Receipt Meta & Status Banner
  let y = 55;
  doc.setFillColor(236, 253, 245);
  doc.setDrawColor(167, 243, 208);
  doc.roundedRect(margin, y, contentWidth, 22, 2.5, 2.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(6, 95, 70);
  doc.text('STATUS: TERVERIFIKASI & LUNAS (MODE PRO AKTIF)', margin + 5, y + 8.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(4, 120, 87);
  doc.text(`Kode Struk Resmi: ${request.receiptCode || request.id}`, margin + 5, y + 16);

  const verifiedDateStr = request.verifiedAt
    ? new Date(request.verifiedAt).toLocaleString('id-ID', {
        dateStyle: 'long',
        timeStyle: 'short',
      })
    : new Date().toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short' });
  doc.text(verifiedDateStr, pageWidth - margin - 5, y + 16, { align: 'right' });

  // Details Table
  y += 32;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 30, 61);
  doc.text('Rincian Pelanggan & Paket Layanan', margin, y);

  y += 5;
  const expiresStr = request.proExpiresAt
    ? new Date(request.proExpiresAt).toLocaleDateString('id-ID', { dateStyle: 'full' })
    : school?.proExpiresAt
      ? new Date(school.proExpiresAt).toLocaleDateString('id-ID', { dateStyle: 'full' })
      : '-';

  const rows: Array<[string, string]> = [
    ['Nama Sekolah', request.schoolName || school?.schoolName || '-'],
    ['NPSN / Kode Sekolah', request.npsn || school?.npsn || '-'],
    ['Pemohon / Admin Sekolah', `${request.requesterName} (@${request.requesterUsername})`],
    ['Paket Mode Pro', `${request.packageName} (${request.durationDays} Hari)`],
    ['Metode Pembayaran', request.paymentMethodLabel || '-'],
    ['Nama Pengirim Rekening / Akun', request.senderName || '-'],
    ['Total Nominal Pembayaran', formatCurrencyIdr(request.amountIdr)],
    ['Masa Aktif Berakhir', expiresStr],
  ];

  const labelW = 64;
  rows.forEach(([label, value], idx) => {
    const rowH = 10.5;
    if (idx % 2 === 0) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, rowH, 'F');
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + rowH, pageWidth - margin, y + rowH);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(label, margin + 4, y + 6.8);

    doc.setFont('helvetica', idx === 6 ? 'bold' : 'normal');
    doc.setFontSize(idx === 6 ? 10 : 9.2);
    doc.setTextColor(15, 30, 61);
    const valLine = doc.splitTextToSize(value, contentWidth - labelW - 8)[0] || value;
    doc.text(valLine, margin + labelW, y + 6.8);

    y += rowH;
  });

  if (request.notes && request.notes.trim()) {
    y += 8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(51, 65, 85);
    doc.text('Catatan Pemohon:', margin, y);
    y += 4.5;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    const noteLines = doc.splitTextToSize(request.notes.trim(), contentWidth);
    doc.text(noteLines, margin, y);
    y += noteLines.length * 4.5;
  }

  // Included features note
  y += 10;
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 24, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 30, 61);
  doc.text('Hak Akses Mode Pro Terbuka:', margin + 4, y + 6.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.3);
  doc.setTextColor(51, 65, 85);
  const featLines = doc.splitTextToSize(
    'DPT & Paslon Tanpa Batas · Manajemen DPTb · Live Monitor Real-Time · Unduh Laporan PDF · Cetak Kartu Pemilih QR · Login Pemilih Scan QR · Identitas & Logo Sekolah · Tema, Font & Animasi Latar Belakang.',
    contentWidth - 8
  );
  doc.text(featLines, margin + 4, y + 12);

  // Master Admin Signature Block (right aligned)
  y += 38;
  const sigW = 74;
  const sigX = pageWidth - margin - sigW;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text('Diverifikasi & Disahkan Oleh,', sigX, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 30, 61);
  doc.text(`Master Admin ${appName}`, sigX, y + 5, { maxWidth: sigW });

  const sigImgTop = y + 8;
  const sigImgH = 22;
  if (signatureImage?.dataUrl) {
    const aspect =
      signatureImage.width > 0 && signatureImage.height > 0
        ? signatureImage.width / signatureImage.height
        : 2;
    const maxW = 48;
    let drawW = sigImgH * aspect;
    let drawH = sigImgH;
    if (drawW > maxW) {
      drawW = maxW;
      drawH = maxW / aspect;
    }
    doc.addImage(
      signatureImage.dataUrl,
      signatureImage.format,
      sigX,
      sigImgTop + (sigImgH - drawH) / 2,
      drawW,
      drawH,
      undefined,
      'FAST'
    );
  }

  const sigLineY = sigImgTop + sigImgH + 3;
  doc.setDrawColor(148, 163, 184);
  doc.line(sigX, sigLineY, pageWidth - margin, sigLineY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(30, 41, 59);
  doc.text('Master Admin Pengelola Platform', sigX, sigLineY + 5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(100, 116, 139);
  doc.text(request.verifiedBy || masterSettings?.updatedBy || 'Master Admin', sigX, sigLineY + 9.5);

  // Footer
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, pageHeight - 17, pageWidth - margin, pageHeight - 17);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Struk pembayaran digital resmi · ${appName}`,
    margin,
    pageHeight - 11
  );

  return doc;
}

export async function downloadProReceiptPdf(params: {
  request: ProUpgradeRequest;
  school?: SchoolAccount | null;
  masterSettings?: Partial<MasterPlatformSettings> | null;
}): Promise<string> {
  const { appLogoUrl } = getDefaultAppIdentity(params.masterSettings);
  const logoImage = await loadPdfLogoImage(appLogoUrl);
  const rawSig = (params.masterSettings?.masterSignatureUrl || '').trim();
  const signatureImage = rawSig ? await loadPdfLogoImage(rawSig) : null;

  const doc = buildProReceiptPdfDocument({
    request: params.request,
    school: params.school,
    masterSettings: params.masterSettings,
    logoImage,
    signatureImage,
  });

  const code = (params.request.receiptCode || params.request.id).replace(/[^a-zA-Z0-9_-]/g, '-');
  const filename = `Struk-Mode-Pro-${code}.pdf`;
  doc.save(filename);
  return filename;
}
