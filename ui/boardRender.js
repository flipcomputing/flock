import { cellText, textColourOn } from './tableCellText.js';
import { drawTally, isTally, tallyCount, tallyStrokes } from './tallyMarks.js';

export const BOARD_FONT_FAMILY =
  "'Atkinson Hyperlegible Next', 'Asap', Helvetica, Arial, sans-serif";
const EMOJI_FONT_FAMILY = "'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif";
const RIGHT_ALIGNED = new Set(['number', 'money']);

function fitText(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  const ellipsis = '…';
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (ctx.measureText(text.slice(0, middle) + ellipsis).width <= width) low = middle;
    else high = middle - 1;
  }
  return low > 0 ? text.slice(0, low) + ellipsis : '';
}

const MIN_PADDING = 8;
const PADDING_SHARE = 0.04;
const FONT_SHARE = 0.6;

const boardPadding = (height) => Math.max(MIN_PADDING, Math.round(height * PADDING_SHARE));

export function boardLayout({ width, height, maxRows }) {
  const padding = boardPadding(height);
  const lines = maxRows + 3;
  const lineHeight = (height - padding * 2) / lines;
  return {
    padding,
    lineHeight,
    fontSize: Math.max(6, Math.floor(lineHeight * FONT_SHARE)),
    cellPadding: Math.max(4, Math.round(lineHeight * 0.3)),
    innerWidth: width - padding * 2,
  };
}

export function boardHeightForFont(fontSize, maxRows) {
  const lines = (maxRows + 3) * ((fontSize + 0.5) / FONT_SHARE);
  let height = lines / (1 - PADDING_SHARE * 2);
  for (let i = 0; i < 3; i++) height = Math.ceil(lines + boardPadding(height) * 2);
  return height;
}

export function boardFont(fontSize, bold = false) {
  return `${bold ? 'bold ' : ''}${fontSize}px ${BOARD_FONT_FAMILY}`;
}

const MIN_TEXT_SCALE = 0.6;

function textWidths(ctx, fontSize, columns, texts, tallies) {
  ctx.font = boardFont(fontSize, true);
  const widths = columns.map((name) => ctx.measureText(name).width);
  ctx.font = boardFont(fontSize);
  texts.forEach((row, r) => {
    row.forEach((text, c) => {
      const tally = tallies?.[r]?.[c] ?? null;
      const width =
        tally === null ? ctx.measureText(text).width : tallyStrokes(tally).width * fontSize;
      widths[c] = Math.max(widths[c], width);
    });
  });
  return widths;
}

export function fitColumns(ctx, layout, columns, texts, tallies) {
  const { innerWidth } = layout;
  let { fontSize, cellPadding } = layout;
  const total = (widths) => widths.reduce((sum, w) => sum + w + cellPadding * 2, 0);
  let widths = textWidths(ctx, fontSize, columns, texts, tallies);
  const natural = total(widths);
  if (natural > innerWidth && natural > 0) {
    const scale = Math.max(MIN_TEXT_SCALE, innerWidth / natural);
    fontSize = Math.max(6, Math.floor(fontSize * scale));
    cellPadding = Math.max(2, Math.round(cellPadding * scale));
    widths = textWidths(ctx, fontSize, columns, texts, tallies);
  }
  const padded = widths.map((w) => w + cellPadding * 2);
  const sum = padded.reduce((acc, w) => acc + w, 0);
  if (sum === 0) return { widths: padded, fontSize, cellPadding };
  if (sum > innerWidth) {
    return { widths: padded.map((w) => (w * innerWidth) / sum), fontSize, cellPadding };
  }
  const extra = (innerWidth - sum) / padded.length;
  return { widths: padded.map((w) => w + extra), fontSize, cellPadding };
}

export function drawBoard(
  ctx,
  { width, height, caption, columns, specs, rows, maxRows, background, moreText, emptyText }
) {
  const layout = boardLayout({ width, height, maxRows });
  const { padding, lineHeight, fontSize } = layout;
  const ink = textColourOn(background) ?? '#ffffff';
  const shown = rows.slice(0, maxRows);
  const texts = shown.map((row) => columns.map((_, c) => cellText(specs[c], row[c] ?? '')));
  const tallies = shown.map((row) =>
    columns.map((_, c) => (isTally(specs[c]) ? tallyCount(row[c] ?? '') : null))
  );
  const {
    widths,
    fontSize: cellFont,
    cellPadding,
  } = fitColumns(ctx, layout, columns, texts, tallies);
  const middle = (line) => padding + lineHeight * (line + 0.5);

  ctx.save();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = ink;

  ctx.font = boardFont(Math.floor(fontSize * 1.1), true);
  ctx.textAlign = 'left';
  ctx.fillText(fitText(ctx, caption, layout.innerWidth), padding, middle(0));

  if (columns.length === 0) {
    ctx.font = boardFont(fontSize);
    ctx.globalAlpha = 0.8;
    ctx.fillText(fitText(ctx, emptyText, layout.innerWidth), padding, middle(1));
    ctx.restore();
    return;
  }

  ctx.globalAlpha = 0.15;
  ctx.fillRect(padding, padding + lineHeight, layout.innerWidth, lineHeight);
  ctx.globalAlpha = 1;

  const drawCell = (text, x, w, line, align) => {
    const fitted = fitText(ctx, text, w - cellPadding * 2);
    ctx.textAlign = align;
    const tx = align === 'right' ? x + w - cellPadding : x + cellPadding;
    ctx.fillText(fitted, tx, middle(line));
  };

  ctx.font = boardFont(cellFont, true);
  let x = padding;
  columns.forEach((name, c) => {
    const align = RIGHT_ALIGNED.has(specs[c]?.type) && !isTally(specs[c]) ? 'right' : 'left';
    drawCell(String(name), x, widths[c], 1, align);
    x += widths[c];
  });

  ctx.font = boardFont(cellFont);
  texts.forEach((row, r) => {
    const line = r + 2;
    const top = padding + lineHeight * line;
    ctx.globalAlpha = 0.2;
    ctx.fillRect(padding, top, layout.innerWidth, Math.max(1, Math.round(lineHeight * 0.03)));
    ctx.globalAlpha = 1;
    x = padding;
    row.forEach((text, c) => {
      const spec = specs[c];
      const value = shown[r][c];
      if (spec?.type === 'color' && value !== '') {
        const inset = Math.max(1, Math.round(lineHeight * 0.08));
        ctx.fillStyle = String(value);
        ctx.fillRect(x + inset, top + inset, widths[c] - inset * 2, lineHeight - inset * 2);
        ctx.fillStyle = textColourOn(String(value)) ?? ink;
        drawCell(text, x, widths[c], line, 'left');
        ctx.fillStyle = ink;
      } else if (
        tallies[r][c] !== null &&
        tallyStrokes(tallies[r][c]).width * cellFont <= widths[c] - cellPadding * 2
      ) {
        drawTally(ctx, tallies[r][c], x + cellPadding, middle(line), cellFont);
      } else if (spec?.type === 'emoji') {
        ctx.font = `${cellFont}px ${EMOJI_FONT_FAMILY}`;
        drawCell(text, x, widths[c], line, 'left');
        ctx.font = boardFont(cellFont);
      } else {
        const right = RIGHT_ALIGNED.has(spec?.type) && !isTally(spec);
        drawCell(text, x, widths[c], line, right ? 'right' : 'left');
      }
      x += widths[c];
    });
  });

  if (moreText) {
    ctx.globalAlpha = 0.8;
    ctx.textAlign = 'left';
    ctx.fillText(fitText(ctx, moreText, layout.innerWidth), padding, middle(maxRows + 2));
  }
  ctx.restore();
}
