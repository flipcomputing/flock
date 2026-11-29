import { cellNumber } from '../api/tables.js';

const STROKE_GAP = 0.24;
const GROUP_GAP = 0.55;
const OVERHANG = 0.1;
const TOP = 0.1;
const BOTTOM = 0.9;

export const isTally = (spec) => spec?.type === 'number' && spec.format === 'tally';

export const MAX_TALLY = 100;

export function tallyCount(value) {
  const number = cellNumber(value);
  return Number.isInteger(number) && number >= 0 && number <= MAX_TALLY ? number : null;
}

export function tallyStrokes(count) {
  const lines = [];
  const groupWidth = STROKE_GAP * 3;
  let x = OVERHANG;
  for (let left = count; left > 0; left -= 5) {
    const strokes = Math.min(left, 4);
    for (let i = 0; i < strokes; i++) {
      const sx = x + i * STROKE_GAP;
      lines.push([sx, TOP, sx, BOTTOM]);
    }
    if (left >= 5) {
      lines.push([x - OVERHANG, BOTTOM - 0.15, x + groupWidth + OVERHANG, TOP + 0.15]);
    }
    x += (left >= 5 ? groupWidth : (strokes - 1) * STROKE_GAP) + GROUP_GAP;
  }
  const width = count > 0 ? x - GROUP_GAP + OVERHANG : 0;
  return { width, lines };
}

export function tallySvg(count) {
  const { width, lines } = tallyStrokes(count);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'table-editor-tally');
  svg.setAttribute('viewBox', `0 0 ${width} 1`);
  svg.setAttribute('width', `${width}em`);
  svg.setAttribute('height', '1em');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', lines.map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join(''));
  svg.append(path);
  return svg;
}

export function drawTally(ctx, count, x, middle, size) {
  const { lines } = tallyStrokes(count);
  const top = middle - size / 2;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = Math.max(1, size * 0.1);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of lines) {
    ctx.moveTo(x + x1 * size, top + y1 * size);
    ctx.lineTo(x + x2 * size, top + y2 * size);
  }
  ctx.stroke();
  ctx.restore();
}
