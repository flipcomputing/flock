import { cellText, textColourOn } from './tableCellText.js';
import { drawTally, isTally, tallyCount, tallyStrokes } from './tallyMarks.js';
import { drawCheckbox, isCheckbox } from './checkboxMarks.js';
import { typedCell } from '../api/tables.js';

export const BOARD_FONT_FAMILY =
  "'Atkinson Hyperlegible Next', 'Asap', Helvetica, Arial, sans-serif";
const EMOJI_FONT_FAMILY = "'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif";
const RIGHT_ALIGNED = new Set(['number', 'money']);

export function fitText(ctx, text, width) {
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
const TIGHT_FONT_SHARE = 0.72;

const boardPadding = (height) => Math.max(MIN_PADDING, Math.round(height * PADDING_SHARE));

export function boardLayout({ width, height, maxRows, fontSize = 0, dataRows = 0 }) {
  const padding = boardPadding(height);
  const space = height - padding * 2;
  let lineHeight = space / (maxRows + 3);
  let rows = maxRows;
  if (fontSize > 0) {
    const room = Math.floor((space * TIGHT_FONT_SHARE) / fontSize + 1e-6) - 2;
    const hidden = dataRows > Math.min(room, maxRows);
    rows = Math.min(maxRows, Math.max(0, hidden ? room - 1 : room));
    const lines = Math.max(1, Math.min(rows, dataRows) + (hidden ? 3 : 2));
    lineHeight = Math.min(fontSize / FONT_SHARE, space / lines);
  }
  return {
    padding,
    lineHeight,
    rows,
    fontSize:
      fontSize > 0
        ? Math.max(1, Math.round(fontSize))
        : Math.max(6, Math.floor(lineHeight * FONT_SHARE)),
    cellPadding: Math.max(fontSize > 0 ? 1 : 4, Math.round(lineHeight * 0.3)),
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

const isSwatch = (spec, value) => spec?.type === 'color' && value !== '';

export function cellMark(spec, value) {
  if (isSwatch(spec, value)) return { width: 1, align: 'left', swatch: true };
  if (isCheckbox(spec) && typedCell(spec, value).ok) {
    const ticked = value === true;
    return {
      width: 1,
      align: 'center',
      draw: (ctx, x, middle, size) => drawCheckbox(ctx, ticked, x, middle, size),
    };
  }
  const tally = isTally(spec) ? tallyCount(value) : null;
  if (tally === null) return null;
  return {
    width: tallyStrokes(tally).width,
    align: 'left',
    draw: (ctx, x, middle, size) => drawTally(ctx, tally, x, middle, size),
  };
}

function columnAlign(spec) {
  if (isCheckbox(spec)) return 'center';
  return RIGHT_ALIGNED.has(spec?.type) && !isTally(spec) ? 'right' : 'left';
}

function textWidths(ctx, fontSize, columns, texts, marks) {
  ctx.font = boardFont(fontSize, true);
  const widths = columns.map((name) => ctx.measureText(name).width);
  ctx.font = boardFont(fontSize);
  texts.forEach((row, r) => {
    row.forEach((text, c) => {
      const mark = marks?.[r]?.[c] ?? null;
      const width = mark === null ? ctx.measureText(text).width : mark.width * fontSize;
      widths[c] = Math.max(widths[c], width);
    });
  });
  return widths;
}

export function fitColumns(ctx, layout, columns, texts, marks) {
  const { innerWidth } = layout;
  let { fontSize, cellPadding } = layout;
  const total = (widths) => widths.reduce((sum, w) => sum + w + cellPadding * 2, 0);
  let widths = textWidths(ctx, fontSize, columns, texts, marks);
  const natural = total(widths);
  if (natural > innerWidth && natural > 0) {
    const scale = Math.max(MIN_TEXT_SCALE, innerWidth / natural);
    fontSize = Math.max(6, Math.floor(fontSize * scale));
    cellPadding = Math.max(2, Math.round(cellPadding * scale));
    widths = textWidths(ctx, fontSize, columns, texts, marks);
  }
  const padded = widths.map((w) => w + cellPadding * 2);
  const sum = padded.reduce((acc, w) => acc + w, 0);
  const fitted = { natural: padded, fontSize, cellPadding };
  if (sum === 0) return { ...fitted, widths: padded };
  if (sum > innerWidth) {
    return { ...fitted, widths: padded.map((w) => (w * innerWidth) / sum) };
  }
  return { ...fitted, widths: evenWidths(padded, innerWidth) };
}

function evenWidths(natural, total) {
  const wide = new Set();
  let share = total / natural.length;
  for (;;) {
    const grown = natural.findIndex((w, c) => !wide.has(c) && w > share);
    if (grown === -1 || wide.size === natural.length - 1) break;
    wide.add(grown);
    const taken = [...wide].reduce((sum, c) => sum + natural[c], 0);
    share = (total - taken) / (natural.length - wide.size);
  }
  return natural.map((w, c) => (wide.has(c) ? w : share));
}

export function drawBoard(
  ctx,
  {
    width,
    height,
    caption,
    columns,
    specs,
    rows,
    maxRows,
    textSize,
    background,
    moreText,
    emptyText,
  }
) {
  const layout = boardLayout({
    width,
    height,
    maxRows,
    fontSize: textSize,
    dataRows: rows.length,
  });
  const { padding, lineHeight, fontSize } = layout;
  const ink = textColourOn(background) ?? '#ffffff';
  const shown = rows.slice(0, layout.rows);
  const texts = shown.map((row) => columns.map((_, c) => cellText(specs[c], row[c] ?? '')));
  const marks = shown.map((row) => columns.map((_, c) => cellMark(specs[c], row[c] ?? '')));
  const {
    widths,
    natural,
    fontSize: cellFont,
    cellPadding,
  } = fitColumns(ctx, layout, columns, texts, marks);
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

  const drawCell = (text, x, c, line, align) => {
    const w = widths[c];
    const fitted = fitText(ctx, text, w - cellPadding * 2);
    ctx.textAlign = align;
    const right = x + (w + Math.min(natural[c], w)) / 2 - cellPadding;
    const tx = { right, center: x + w / 2 }[align] ?? x + cellPadding;
    ctx.fillText(fitted, tx, middle(line));
  };

  ctx.font = boardFont(cellFont, true);
  let x = padding;
  columns.forEach((name, c) => {
    drawCell(String(name), x, c, 1, columnAlign(specs[c]));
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
      if (marks[r][c]?.swatch) {
        const inset = Math.max(1, Math.round(lineHeight * 0.08));
        ctx.fillStyle = String(value);
        ctx.fillRect(x + inset, top + inset, widths[c] - inset * 2, lineHeight - inset * 2);
        ctx.fillStyle = ink;
      } else if (marks[r][c] && marks[r][c].width * cellFont <= widths[c] - cellPadding * 2) {
        const mark = marks[r][c];
        const left =
          mark.align === 'center' ? x + (widths[c] - mark.width * cellFont) / 2 : x + cellPadding;
        mark.draw(ctx, left, middle(line), cellFont);
      } else if (spec?.type === 'emoji') {
        ctx.font = `${cellFont}px ${EMOJI_FONT_FAMILY}`;
        drawCell(text, x, c, line, 'left');
        ctx.font = boardFont(cellFont);
      } else {
        drawCell(text, x, c, line, columnAlign(spec));
      }
      x += widths[c];
    });
  });

  if (moreText) {
    ctx.globalAlpha = 0.8;
    ctx.textAlign = 'left';
    ctx.fillText(fitText(ctx, moreText, layout.innerWidth), padding, middle(layout.rows + 2));
  }
  ctx.restore();
}
