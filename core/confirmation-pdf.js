import { isReviewOnlyDimension } from './review-references.js';

const A4 = [595.28, 841.89];

export function confirmationDimensions(source) {
  return (source?.dimensions || []).filter((dimension) => !isReviewOnlyDimension(dimension));
}

function wrap(text, font, size, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(test, size) <= maxWidth || !line) line = test;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

function safe(value, fallback = '—') {
  const text = String(value ?? '').trim();
  return text || fallback;
}

export function confirmationArcPoints(entity, minimumSegments = 32) {
  if (Array.isArray(entity?.previewPoints) && entity.previewPoints.length > 1) return entity.previewPoints;
  const cx = Number(entity?.cx), cy = Number(entity?.cy), radius = Number(entity?.r);
  const start = Number.isFinite(Number(entity?.travelStartDeg)) ? Number(entity.travelStartDeg) : Number(entity?.startDeg);
  let sweep;
  if (Number.isFinite(Number(entity?.travelSweepDeg))) sweep = Number(entity.travelSweepDeg);
  else {
    const end = Number(entity?.endDeg);
    sweep = ((end - start) % 360 + 360) % 360;
    if (sweep === 0) sweep = 360;
  }
  if (![cx, cy, radius, start, sweep].every(Number.isFinite) || !(radius > 0)) return [];
  const count = Math.max(minimumSegments, Math.ceil(Math.abs(sweep) / 7.5));
  return Array.from({ length: count + 1 }, (_, index) => {
    const angle = (start + sweep * index / count) * Math.PI / 180;
    return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
  });
}

export function confirmationPartSizeText(part) {
  if (part.profile?.type === 'rectangle') return `${part.profile.width} x ${part.profile.height} mm`;
  if (part.profile?.type === 'quadrilateral') return `T ${part.profile.lengths.top} / B ${part.profile.lengths.bottom} / L ${part.profile.lengths.left} / R ${part.profile.lengths.right} mm`;
  if (part.profile?.type === 'path') return `Measured curved perimeter - ${part.profile.segments?.length || 0} segments`;
  if (part.profile?.type === 'circle') return `Diameter ${part.profile.diameter ?? '—'} mm`;
  return 'Measured profile';
}

function drawLines(page, lines, x, y, font, size, lineHeight, options = {}) {
  for (const line of lines) {
    page.drawText(line, { x, y, font, size, ...options });
    y -= lineHeight;
  }
  return y;
}

async function embedPreview(pdfDoc, source) {
  if (!source?.previewUrl) return null;
  try {
    const response = await fetch(source.previewUrl, { cache: 'no-store' });
    if (!response.ok) return null;
    const bytes = await response.arrayBuffer();
    const type = String(response.headers.get('content-type') || '').toLowerCase();
    if (type.includes('png') || source.previewUrl.startsWith('data:image/png')) return await pdfDoc.embedPng(bytes);
    return await pdfDoc.embedJpg(bytes);
  } catch {
    return null;
  }
}

export function drawCompiledGeometry(page, geometry, x, y, width, height, font, fontBold, rgb) {
  if (!geometry?.ok || !Array.isArray(geometry.parts) || !geometry.parts.length) return false;
  page.drawRectangle({ x, y, width, height, borderWidth: 0.6, borderColor: rgb(0.7, 0.7, 0.7) });
  const cols = geometry.parts.length > 1 ? 2 : 1;
  const rows = Math.ceil(geometry.parts.length / cols);
  const cellW = width / cols;
  const cellH = height / rows;

  geometry.parts.forEach((part, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const cellX = x + col * cellW;
    const cellY = y + height - (row + 1) * cellH;
    const labelH = 22;
    const footerH = 16;
    const pad = 12;
    const availW = cellW - pad * 2;
    const availH = cellH - pad * 2 - labelH - footerH;
    const scale = Math.min(availW / part.bounds.width, availH / part.bounds.height);
    const ox = cellX + (cellW - part.bounds.width * scale) / 2;
    const oy = cellY + footerH + pad + (availH - part.bounds.height * scale) / 2;

    page.drawText(safe(part.label, `Part ${index + 1}`), { x: cellX + pad, y: cellY + cellH - 15, font: fontBold, size: 8 });
    for (const entity of part.entities || []) {
      const thickness = entity.role === 'outer' ? 1.2 : 0.85;
      if (entity.type === 'circle') {
        page.drawCircle({ x: ox + entity.cx * scale, y: oy + entity.cy * scale, size: entity.r * scale, borderWidth: thickness, borderColor: rgb(0.08, 0.08, 0.08) });
      } else if (entity.type === 'arc') {
        const pts = confirmationArcPoints(entity);
        for (let i = 0; i < pts.length - 1; i += 1) {
          const a = pts[i], b = pts[i + 1];
          page.drawLine({ start: { x: ox + a.x * scale, y: oy + a.y * scale }, end: { x: ox + b.x * scale, y: oy + b.y * scale }, thickness, color: rgb(0.08, 0.08, 0.08) });
        }
      } else if (entity.type === 'polyline' && entity.points?.length) {
        const pts = entity.points;
        for (let i = 0; i < pts.length; i += 1) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          if (i === pts.length - 1 && entity.closed === false) break;
          page.drawLine({ start: { x: ox + a.x * scale, y: oy + a.y * scale }, end: { x: ox + b.x * scale, y: oy + b.y * scale }, thickness, color: rgb(0.08, 0.08, 0.08) });
        }
      }
    }
    const sizeText = confirmationPartSizeText(part);
    page.drawText(sizeText, { x: cellX + pad, y: cellY + 6, font, size: 7, color: rgb(0.3, 0.3, 0.3) });
  });
  return true;
}

function drawHeader(page, fontBold, job, label) {
  page.drawText('QUICK DXF - CUSTOMER CONFIRMATION', { x: 36, y: 808, font: fontBold, size: 12 });
  page.drawText(`${label}   Job ${safe(job.jobRef, job.id)}   Rev ${job.revision}`, { x: 36, y: 789, font: fontBold, size: 9 });
  page.drawLine({ start: { x: 36, y: 780 }, end: { x: 559, y: 780 }, thickness: 0.7 });
}

function drawApproval(page, font, fontBold, y) {
  const statement = 'I confirm the drawing(s), figured dimensions, feature positions and pane quantities shown in this revision match the item(s) I require to be manufactured.';
  y = drawLines(page, wrap(statement, fontBold, 9, 520), 36, y, fontBold, 9, 12);
  y -= 18;
  page.drawLine({ start: { x: 36, y }, end: { x: 275, y }, thickness: 0.7 });
  page.drawLine({ start: { x: 320, y }, end: { x: 559, y }, thickness: 0.7 });
  page.drawText('Customer signature', { x: 36, y: y - 13, font, size: 8 });
  page.drawText('Date', { x: 320, y: y - 13, font, size: 8 });
  y -= 48;
  page.drawLine({ start: { x: 36, y }, end: { x: 275, y }, thickness: 0.7 });
  page.drawLine({ start: { x: 320, y }, end: { x: 559, y }, thickness: 0.7 });
  page.drawText('Staff signature', { x: 36, y: y - 13, font, size: 8 });
  page.drawText('Date', { x: 320, y: y - 13, font, size: 8 });
}

function drawDimensionTable(page, source, font, fontBold, startY, includeFooter = true) {
  const x = 36;
  const cols = [x, 310, 408, 559];
  let y = startY;
  page.drawText('CONFIRMED DIMENSIONS', { x, y, font: fontBold, size: 9 });
  y -= 16;
  page.drawLine({ start: { x, y: y + 4 }, end: { x: cols[3], y: y + 4 }, thickness: 0.6 });
  page.drawText('Description', { x: cols[0], y, font: fontBold, size: 8 });
  page.drawText('Value', { x: cols[1], y, font: fontBold, size: 8 });
  page.drawText('Reference', { x: cols[2], y, font: fontBold, size: 8 });
  y -= 13;
  for (const d of confirmationDimensions(source)) {
    const desc = safe(d.label, 'Dimension');
    const descLines = wrap(desc, font, 7.5, cols[1] - cols[0] - 8).slice(0, 2);
    page.drawText(descLines[0] || '', { x: cols[0], y, font, size: 7.5 });
    if (descLines[1]) page.drawText(descLines[1], { x: cols[0], y: y - 9, font, size: 7.5 });
    page.drawText(`${d.valueMm ?? '—'} mm`, { x: cols[1], y, font, size: 7.5 });
    const ref = d.relativeToFeatureId ? 'EDGE FROM PREVIOUS CUT-OUT' : String(d.reference || 'unknown').toUpperCase() + (d.fromEdge && d.fromEdge !== 'unknown' ? ` FROM ${String(d.fromEdge).toUpperCase()}` : '');
    page.drawText(ref, { x: cols[2], y, font, size: 7.5 });
    y -= descLines[1] ? 22 : 15;
    page.drawLine({ start: { x, y: y + 5 }, end: { x: cols[3], y: y + 5 }, thickness: 0.25 });
  }
  if (includeFooter) page.drawText('Figured dimensions are authoritative. This sheet records the values confirmed for manufacture.', { x, y: 24, font, size: 7 });
  return y;
}

export async function buildConfirmationPdf(job) {
  const { PDFDocument, StandardFonts, rgb } = await import('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm');
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const sources = Array.isArray(job.sources) ? job.sources : [];

  if (sources.length > 1) {
    const page = pdfDoc.addPage(A4);
    drawHeader(page, fontBold, job, 'Approval summary');
    let y = 748;
    const fields = [
      ['Customer', safe(job.customerName)], ['Date', safe(job.date)], ['Staff', safe(job.staffName)], ['Drawings', String(sources.length)],
    ];
    for (const [label, value] of fields) {
      page.drawText(`${label}:`, { x: 36, y, font: fontBold, size: 9 });
      page.drawText(value, { x: 120, y, font, size: 9 });
      y -= 20;
    }
    y -= 8;
    page.drawText('INCLUDED DRAWINGS', { x: 36, y, font: fontBold, size: 9 });
    y -= 18;
    sources.forEach((source, index) => {
      page.drawText(`Drawing ${String.fromCharCode(65 + index)} - ${safe(source.name)}`, { x: 36, y, font, size: 8 });
      page.drawText(`${confirmationDimensions(source).length} confirmed dimensions`, { x: 400, y, font, size: 8 });
      y -= 16;
    });
    y -= 25;
    drawApproval(page, font, fontBold, y);
    page.drawText(`Job ${safe(job.jobRef, job.id)} - Revision ${job.revision}`, { x: 36, y: 24, font, size: 7, color: rgb(0.3, 0.3, 0.3) });
  }

  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index];
    const page = pdfDoc.addPage(A4);
    const label = `Drawing ${String.fromCharCode(65 + index)}`;
    drawHeader(page, fontBold, job, label);
    page.drawText(safe(source.name), { x: 36, y: 760, font: fontBold, size: 10 });
    const manufacturing = source.toughened ? `Toughened: Yes · Glass thickness: ${source.glassThicknessMm ?? '—'} mm` : 'Toughened: No';
    page.drawText(manufacturing, { x: 36, y: 746, font, size: 7.5 });
    const finishes = (source.analysis?.parts || []).flatMap((part) => (part.features || []).filter((feature) => ['rectangular_cutout','slot','corner_notch','edge_notch'].includes(feature.type)).map((feature) => `${safe(feature.id, feature.type)}: ${feature.cutout_finish === 'polished' ? 'Polished' : feature.cutout_finish === 'unpolished' ? 'Unpolished' : 'Not confirmed'}`));
    if (finishes.length) page.drawText(`Cut-out finishes: ${finishes.join(' · ').slice(0, 105)}`, { x: 36, y: 735, font, size: 7 });

    let tableY = 420;
    const cleanDrawn = drawCompiledGeometry(page, source.compiledGeometry, 36, 445, 523, 280, font, fontBold, rgb);
    if (!cleanDrawn) {
      const image = await embedPreview(pdfDoc, source);
      if (image) {
        const bounds = image.scale(1);
        const maxW = 523, maxH = 280;
        const scale = Math.min(maxW / bounds.width, maxH / bounds.height, 1);
        const w = bounds.width * scale, h = bounds.height * scale;
        page.drawRectangle({ x: 36, y: 445, width: 523, height: 280, borderWidth: 0.5, borderColor: rgb(0.75, 0.75, 0.75) });
        page.drawImage(image, { x: 36 + (523 - w) / 2, y: 445 + (280 - h) / 2, width: w, height: h });
      } else {
        page.drawText('Clean geometry preview unavailable - release must remain blocked.', { x: 36, y: 700, font: fontBold, size: 9 });
        tableY = 660;
      }
    }

    const remainingY = drawDimensionTable(page, source, font, fontBold, tableY);
    if (sources.length === 1) {
      if (remainingY > 145) drawApproval(page, font, fontBold, Math.min(remainingY - 12, 145));
      else page.drawText('See following page for approval signature area.', { x: 36, y: 55, font: fontBold, size: 8 });
    } else {
      page.drawText('Customer initials: __________________', { x: 36, y: 55, font: fontBold, size: 8 });
    }
  }

  if (sources.length === 1 && confirmationDimensions(sources[0]).length > 11) {
    const page = pdfDoc.addPage(A4);
    drawHeader(page, fontBold, job, 'Approval signature');
    drawApproval(page, font, fontBold, 700);
  }

  const schedule = Array.isArray(job.paneSchedule) ? job.paneSchedule : [];
  for (let start = 0; start < schedule.length; start += 17) {
    const page = pdfDoc.addPage(A4);
    drawHeader(page, fontBold, job, 'Pane schedule');
    page.drawText('One DXF per shape. Make the listed number of panes for each file.', { x: 36, y: 749, font, size: 9 });
    let y = 712;
    for (const row of schedule.slice(start, start + 17)) {
      page.drawText(`Drawing ${row.drawing}, pane ${row.part}   QUANTITY: ${row.count}`, { x: 36, y, font: fontBold, size: 9 });
      page.drawText(row.filename, { x: 36, y: y - 12, font, size: 7.5 });
      y -= 29;
    }
    drawApproval(page, font, fontBold, Math.min(165, y - 10));
  }
  return await pdfDoc.save();
}
