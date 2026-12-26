import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as QRCodeCore from 'qrcode/lib/core/qrcode.js';
import type { BoxRecord, ConditionProofRecord } from './types.js';
import { BOX_STATUS_LABELS, PRIORITY_TAGS, ROOMS } from './types.js';

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function safeAscii(input: string): string {
  // Standard PDF WinAnsi fonts reject emojis/non-Latin1 glyphs; sanitize cleanly
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = safeAscii(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawVectorQr(
  page: import('pdf-lib').PDFPage,
  url: string,
  x: number,
  y: number,
  size: number,
) {
  const qr = QRCodeCore.create(url, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const quiet = 1;
  const total = count + quiet * 2;
  const cell = size / total;
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.modules.get(r, c)) {
        page.drawRectangle({
          x: x + (c + quiet) * cell,
          y: y + size - (r + quiet + 1) * cell,
          width: cell + 0.05,
          height: cell + 0.05,
          color: rgb(0.06, 0.09, 0.16),
        });
      }
    }
  }
}

/**
 * Generates a real Printable QR Box Labels Sheet PDF (2x3 labels per US Letter page).
 */
export async function generateQrLabelsPdf(args: {
  moveTitle: string;
  boxes: BoxRecord[];
  shareToken: string;
  origin: string;
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`MoveBox QR Labels - ${safeAscii(args.moveTitle)}`);
  pdf.setProducer('MoveBox by DevWright Labs');

  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await pdf.embedFont(StandardFonts.Helvetica);

  const pageW = 612;
  const pageH = 792;
  const marginX = 36;
  const marginY = 36;
  const cols = 2;
  const rows = 3;
  const gapX = 16;
  const gapY = 16;
  const cardW = (pageW - marginX * 2 - gapX) / cols;
  const cardH = (pageH - marginY * 2 - gapY * (rows - 1)) / rows;

  const list = args.boxes.length > 0 ? args.boxes : [];
  const totalPages = Math.max(1, Math.ceil(list.length / (cols * rows)));

  for (let p = 0; p < totalPages; p++) {
    const page = pdf.addPage([pageW, pageH]);
    if (list.length === 0) {
      page.drawText('MoveBox Printable QR Labels', { x: 48, y: pageH - 80, size: 18, font: fontBold, color: rgb(0.06, 0.3, 0.36) });
      page.drawText('Add boxes in MoveBox to print QR labels for your move.', { x: 48, y: pageH - 110, size: 12, font: fontReg, color: rgb(0.25, 0.3, 0.35) });
      continue;
    }

    const slice = list.slice(p * 6, p * 6 + 6);
    for (let i = 0; i < slice.length; i++) {
      const box = slice[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = marginX + col * (cardW + gapX);
      const y = pageH - marginY - (row + 1) * cardH - row * gapY;

      const roomSpec = ROOMS.find((r) => r.id === box.room) || ROOMS[0];
      const [rr, rg, rb] = hexToRgb01(roomSpec.color);

      // Card border
      page.drawRectangle({
        x,
        y,
        width: cardW,
        height: cardH,
        color: rgb(1, 1, 1),
        borderColor: rgb(0.8, 0.83, 0.86),
        borderWidth: 1.2,
      });

      // Room color header bar
      page.drawRectangle({
        x,
        y: y + cardH - 42,
        width: cardW,
        height: 42,
        color: rgb(rr, rg, rb),
      });

      page.drawText(safeAscii(box.boxCode), {
        x: x + 12,
        y: y + cardH - 27,
        size: 18,
        font: fontBold,
        color: rgb(1, 1, 1),
      });

      page.drawText(safeAscii(box.room.toUpperCase()), {
        x: x + cardW - 110,
        y: y + cardH - 25,
        size: 11,
        font: fontBold,
        color: rgb(1, 1, 1),
      });

      // QR Code on left
      const peekUrl = `${args.origin.replace(/\/+$/, '')}/peek/${args.shareToken}/${encodeURIComponent(box.boxCode)}`;
      const qrSize = 96;
      drawVectorQr(page, peekUrl, x + 12, y + cardH - 42 - qrSize - 12, qrSize);

      // Priority badges on right of QR
      let badgeY = y + cardH - 64;
      const badgeX = x + 118;
      const tags: string[] = box.priorities.map((id) => PRIORITY_TAGS.find((t) => t.id === id)?.short || id.toUpperCase());
      if (box.isHeavy) tags.push('HEAVY');

      for (const tag of tags.slice(0, 4)) {
        const isWarn = tag === 'FRAGILE' || tag === 'NIGHT 1' || tag === 'HEAVY';
        page.drawRectangle({
          x: badgeX,
          y: badgeY - 4,
          width: cardW - 130,
          height: 18,
          color: isWarn ? rgb(0.99, 0.9, 0.85) : rgb(0.92, 0.94, 0.96),
          borderColor: isWarn ? rgb(0.85, 0.45, 0.1) : rgb(0.7, 0.75, 0.8),
          borderWidth: 0.75,
        });
        page.drawText(safeAscii(tag), {
          x: badgeX + 6,
          y: badgeY + 1,
          size: 9,
          font: fontBold,
          color: isWarn ? rgb(0.6, 0.15, 0.05) : rgb(0.15, 0.2, 0.28),
        });
        badgeY -= 22;
      }

      if (tags.length === 0) {
        page.drawText('STANDARD BOX', {
          x: badgeX,
          y: badgeY,
          size: 9,
          font: fontBold,
          color: rgb(0.4, 0.45, 0.5),
        });
      }

      // Items preview at bottom
      const previewText = box.items.length > 0 ? `Items: ${box.items.join(', ')}` : 'Scan QR to peek inside without cutting tape';
      const lines = wrapText(previewText, 42).slice(0, 3);
      let lineY = y + 54;
      for (const l of lines) {
        page.drawText(l, { x: x + 12, y: lineY, size: 9, font: fontReg, color: rgb(0.15, 0.2, 0.25) });
        lineY -= 12;
      }

      page.drawText('MoveBox - Scan QR to peek inside', {
        x: x + 12,
        y: y + 10,
        size: 8,
        font: fontReg,
        color: rgb(0.45, 0.5, 0.55),
      });
    }
  }

  return pdf.save();
}

/**
 * Generates a Printable Master Inventory PDF (offline backup for when the new home has no Wi-Fi).
 */
export async function generateMasterInventoryPdf(args: {
  moveTitle: string;
  piUsername: string;
  moveDate: string | null;
  boxes: BoxRecord[];
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`MoveBox Master Inventory - ${safeAscii(args.moveTitle)}`);
  pdf.setProducer('MoveBox by DevWright Labs');

  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await pdf.embedFont(StandardFonts.Helvetica);

  const pageW = 612;
  const pageH = 792;
  let page = pdf.addPage([pageW, pageH]);
  let y = pageH - 48;

  const drawHeader = () => {
    page.drawRectangle({ x: 0, y: pageH - 72, width: pageW, height: 72, color: rgb(0.06, 0.3, 0.36) });
    page.drawText('MoveBox - Printable Master Inventory', { x: 36, y: pageH - 36, size: 17, font: fontBold, color: rgb(1, 1, 1) });
    page.drawText(
      safeAscii(`Move: ${args.moveTitle} | Owner: @${args.piUsername} | Move Date: ${args.moveDate || 'Not set'} | Total Boxes: ${args.boxes.length}`),
      { x: 36, y: pageH - 56, size: 9.5, font: fontReg, color: rgb(0.92, 0.96, 0.98) },
    );
    y = pageH - 96;
  };

  drawHeader();

  const byRoom = new Map<string, BoxRecord[]>();
  for (const b of args.boxes) {
    const arr = byRoom.get(b.room) || [];
    arr.push(b);
    byRoom.set(b.room, arr);
  }

  if (args.boxes.length === 0) {
    page.drawText('No boxes recorded yet.', { x: 36, y, size: 11, font: fontReg, color: rgb(0.3, 0.35, 0.4) });
  } else {
    for (const [room, roomBoxes] of byRoom.entries()) {
      if (y < 90) {
        page = pdf.addPage([pageW, pageH]);
        drawHeader();
      }
      const roomSpec = ROOMS.find((r) => r.id === room) || ROOMS[0];
      const [rr, rg, rb] = hexToRgb01(roomSpec.color);
      page.drawRectangle({ x: 36, y: y - 4, width: pageW - 72, height: 22, color: rgb(rr, rg, rb) });
      page.drawText(safeAscii(`${room.toUpperCase()} (${roomBoxes.length} boxes)`), {
        x: 44,
        y: y + 3,
        size: 10.5,
        font: fontBold,
        color: rgb(1, 1, 1),
      });
      y -= 26;

      for (const box of roomBoxes) {
        const tags = box.priorities.map((id) => PRIORITY_TAGS.find((t) => t.id === id)?.short || id).join(', ');
        const statusLabel = BOX_STATUS_LABELS[box.status] || box.status;
        const headerLine = safeAscii(`${box.boxCode}  [${statusLabel}]${tags ? '  |  ' + tags : ''}${box.isHeavy ? '  |  HEAVY' : ''}`);
        const itemLines = wrapText(box.items.length > 0 ? box.items.join(', ') : '(No items listed)', 82);
        const needed = 18 + itemLines.length * 13 + 8;

        if (y - needed < 48) {
          page = pdf.addPage([pageW, pageH]);
          drawHeader();
        }

        page.drawText(headerLine, { x: 42, y, size: 10, font: fontBold, color: rgb(0.08, 0.12, 0.18) });
        y -= 14;
        for (const il of itemLines) {
          page.drawText(il, { x: 52, y, size: 9, font: fontReg, color: rgb(0.25, 0.3, 0.35) });
          y -= 12;
        }
        y -= 6;
      }
      y -= 8;
    }
  }

  return pdf.save();
}

/**
 * Generates a Certified Moving Damage Claim PDF with SHA-256 photo fingerprints & timestamps.
 */
export async function generateDamageClaimPdf(args: {
  claimId: string;
  moveTitle: string;
  piUsername: string;
  moveDate: string | null;
  proofs: ConditionProofRecord[];
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`MoveBox Certified Damage Claim - ${safeAscii(args.claimId)}`);
  pdf.setProducer('MoveBox by DevWright Labs');

  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await pdf.embedFont(StandardFonts.Helvetica);
  const fontMono = await pdf.embedFont(StandardFonts.Courier);

  const pageW = 612;
  const pageH = 792;
  let page = pdf.addPage([pageW, pageH]);
  let y = pageH - 48;

  const damagedProofs = args.proofs.filter((p) => p.damaged);
  const claimList = damagedProofs.length > 0 ? damagedProofs : args.proofs;
  const totalClaimedPi = claimList.reduce((acc, p) => acc + (Number.isFinite(p.declaredValuePi) ? p.declaredValuePi : 0), 0);

  const drawHeader = () => {
    page.drawRectangle({ x: 0, y: pageH - 86, width: pageW, height: 86, color: rgb(0.06, 0.3, 0.36) });
    page.drawText('MoveBox - Certified Moving Damage Claim Packet', { x: 36, y: pageH - 34, size: 16, font: fontBold, color: rgb(1, 1, 1) });
    page.drawText(
      safeAscii(`Claim ID: ${args.claimId}  |  Generated: ${new Date().toISOString()}`),
      { x: 36, y: pageH - 54, size: 9.5, font: fontReg, color: rgb(0.95, 0.85, 0.6) },
    );
    page.drawText(
      safeAscii(`Owner: @${args.piUsername}  |  Move: ${args.moveTitle}  |  Move Date: ${args.moveDate || 'Not set'}`),
      { x: 36, y: pageH - 72, size: 9.5, font: fontReg, color: rgb(0.9, 0.95, 0.98) },
    );
    y = pageH - 110;
  };

  drawHeader();

  // Summary box
  page.drawRectangle({
    x: 36,
    y: y - 46,
    width: pageW - 72,
    height: 52,
    color: rgb(0.97, 0.96, 0.93),
    borderColor: rgb(0.85, 0.47, 0.02),
    borderWidth: 1,
  });
  page.drawText(
    safeAscii(`Items Included: ${claimList.length}  (${damagedProofs.length} flagged damaged)   |   Total Declared Value: ${totalClaimedPi.toFixed(2)} Pi`),
    { x: 48, y: y - 16, size: 11, font: fontBold, color: rgb(0.06, 0.3, 0.36) },
  );
  page.drawText(
    'Every photo below carries a SHA-256 cryptographic digest and UTC capture timestamp.',
    { x: 48, y: y - 34, size: 9, font: fontReg, color: rgb(0.28, 0.33, 0.38) },
  );
  y -= 72;

  if (claimList.length === 0) {
    page.drawText('No condition proofs recorded yet.', { x: 36, y, size: 11, font: fontReg, color: rgb(0.3, 0.35, 0.4) });
  } else {
    for (let idx = 0; idx < claimList.length; idx++) {
      const p = claimList[idx];
      const blockHeight = p.damaged ? 132 : 88;
      if (y - blockHeight < 64) {
        page = pdf.addPage([pageW, pageH]);
        drawHeader();
      }

      page.drawRectangle({
        x: 36,
        y: y - blockHeight + 16,
        width: pageW - 72,
        height: blockHeight,
        color: rgb(1, 1, 1),
        borderColor: p.damaged ? rgb(0.75, 0.15, 0.15) : rgb(0.8, 0.83, 0.86),
        borderWidth: 1,
      });

      const title = safeAscii(`${idx + 1}. ${p.itemName}${p.boxCode ? ' (' + p.boxCode + ')' : ''}  -  ${p.declaredValuePi.toFixed(2)} Pi  [${p.damaged ? 'DAMAGED' : 'PRE-MOVE PROOF'}]`);
      page.drawText(title, { x: 46, y: y - 2, size: 10.5, font: fontBold, color: p.damaged ? rgb(0.7, 0.1, 0.1) : rgb(0.08, 0.12, 0.18) });

      page.drawText(safeAscii(`Pre-Move Timestamp (UTC): ${p.preCapturedAt}`), { x: 46, y: y - 20, size: 8.5, font: fontReg, color: rgb(0.25, 0.3, 0.35) });
      page.drawText(safeAscii(`Pre-Move SHA-256: ${p.prePhotoSha256}`), { x: 46, y: y - 34, size: 7.5, font: fontMono, color: rgb(0.06, 0.3, 0.36) });
      page.drawText(safeAscii(`Pre-Move Condition: ${p.preNotes || 'Intact prior to loading'}`).slice(0, 92), { x: 46, y: y - 48, size: 8.5, font: fontReg, color: rgb(0.2, 0.25, 0.3) });

      if (p.damaged) {
        page.drawText(safeAscii(`Post-Move Timestamp (UTC): ${p.postCapturedAt || 'Recorded on delivery'}`), { x: 46, y: y - 68, size: 8.5, font: fontBold, color: rgb(0.7, 0.1, 0.1) });
        page.drawText(safeAscii(`Post-Move SHA-256: ${p.postPhotoSha256 || 'No post-move photo attached'}`), { x: 46, y: y - 82, size: 7.5, font: fontMono, color: rgb(0.6, 0.1, 0.1) });
        page.drawText(safeAscii(`Damage Description: ${p.postNotes || 'Damage reported after unload'}`).slice(0, 92), { x: 46, y: y - 96, size: 8.5, font: fontReg, color: rgb(0.2, 0.2, 0.25) });
      }

      y -= blockHeight + 14;
    }
  }

  const footerY = Math.max(30, y - 10);
  page.drawText(
    'Disclaimer: MoveBox prepares this timestamped cryptographic record; it does not file insurance claims or guarantee claim outcomes.',
    { x: 36, y: footerY, size: 8, font: fontReg, color: rgb(0.42, 0.46, 0.5) },
  );

  return pdf.save();
}
