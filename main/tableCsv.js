import {
  CSV_LIMITS,
  normaliseColour,
  normaliseDate,
  normaliseDateTime,
  normaliseMoney,
  normaliseTime,
  parseNumberText,
} from '../api/tables.js';
import { CURRENCY_SYMBOLS, formatMoney } from '../blocks/tableData.js';
import { limitName } from '../blocks/nameLength.js';
import { TABLE_COLUMN_NAME_MAX_LENGTH } from '../config.js';

export { CSV_LIMITS };

export const BOM = String.fromCharCode(0xfeff);

const FORMULA_START = /^[=+\-@\t\r\n]/;
const needsGuard = (text) => FORMULA_START.test(text.replace(/^'*/, ''));

function typedText(spec, value) {
  if (!Number.isFinite(value)) return String(value);
  if (spec?.type === 'money') return formatMoney(value, spec.currency);
  if (spec?.type === 'number' && spec.format === 'percent') return `${value}%`;
  return String(value);
}

function csvField(value, spec, delimiter = ',') {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  let text = typeof value === 'number' ? typedText(spec, value) : String(value);
  if (typeof value === 'string' && needsGuard(text)) text = `'${text}`;
  const quote = /["\r\n]/.test(text) || text.includes(delimiter);
  return quote ? `"${text.replaceAll('"', '""')}"` : text;
}

const headerText = (name, spec) =>
  spec?.type === 'number' && spec.unit ? `${name} (${spec.unit})` : name;

export function tableToText(columns, rows, specs = [], { delimiter = ',', header = true } = {}) {
  const field = (value, spec) => {
    const text = csvField(value, spec, delimiter);
    return delimiter === ',' && columns.length === 1 && text === '' ? '""' : text;
  };
  const head = header ? [columns.map((name, i) => field(headerText(name, specs[i])))] : [];
  const body = rows.map((row) => columns.map((_, i) => field(row[i], specs[i])));
  const lines = [...head, ...body].map((cells) => cells.join(delimiter));
  return `${lines.join('\r\n')}\r\n`;
}

export const tableToCsv = (columns, rows, specs = []) => tableToText(columns, rows, specs);

export function csvFileName(tableName) {
  const base = String(tableName ?? '')
    .replace(/[\p{Cc}\\/:*?"<>|]/gu, '')
    .trim()
    .slice(0, 50);
  return `${base || 'table'}.csv`;
}

export class CsvImportError extends Error {
  constructor(key) {
    super(key);
    this.key = key;
  }
}

export function decodeCsv(buffer) {
  const bytes = new Uint8Array(buffer);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  if (text.includes('\u0000')) throw new CsvImportError('table_csv_not_text');
  return text.startsWith(BOM) ? text.slice(1) : text;
}

function closesCleanly(text, from, delimiter) {
  for (let i = from; i < text.length; i++) {
    if (text[i] !== '"') continue;
    if (text[i + 1] === '"') {
      i++;
      continue;
    }
    const next = text[i + 1];
    return next === undefined || next === delimiter || next === '\r' || next === '\n';
  }
  return false;
}

export function parseCsv(
  text,
  limits = CSV_LIMITS,
  { delimiter = ',', keepBlankLines = false, strictQuotes = false } = {}
) {
  const maxLines = (limits.rows ?? Infinity) + 1;
  const lines = [];
  const found = { moreRows: false, moreColumns: false, longCells: false, unclosedQuote: false };
  let row = [];
  let field = '';
  let quoted = false;
  let lineQuoted = false;
  let inQuotes = false;
  let done = false;

  const endField = () => {
    if (row.length < limits.columns) {
      if (field.length > limits.cell) {
        field = field.slice(0, limits.cell);
        found.longCells = true;
      }
      row.push(field);
    } else {
      found.moreColumns = true;
    }
    field = '';
    quoted = false;
  };
  const endRow = () => {
    endField();
    const blank = !keepBlankLines && row.length === 1 && row[0] === '' && !lineQuoted;
    if (!blank) {
      if (lines.length === maxLines) {
        found.moreRows = true;
        done = true;
      } else {
        lines.push(row);
      }
    }
    row = [];
    lineQuoted = false;
  };

  for (let i = 0; i < text.length && !done; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else inQuotes = false;
    } else if (
      ch === '"' &&
      field === '' &&
      !quoted &&
      (!strictQuotes || closesCleanly(text, i + 1, delimiter))
    ) {
      inQuotes = true;
      quoted = true;
      lineQuoted = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      field += ch;
    }
  }
  if (inQuotes) found.unclosedQuote = true;
  if (!done && (field !== '' || row.length || quoted)) endRow();
  return { lines, ...found };
}

export function parseClipboardText(text) {
  if (text.length > CSV_LIMITS.bytes) throw new CsvImportError('table_paste_too_large');
  return parseCsv(text.replaceAll('\u0000', ''), CSV_LIMITS, {
    delimiter: '\t',
    keepBlankLines: true,
    strictQuotes: true,
  });
}

const unguard = (text) => (text.startsWith("'") && needsGuard(text) ? text.slice(1) : text);

const plainNumber = (text) => text !== '' && Number.isFinite(Number(text));

const SYMBOL_CURRENCY = Object.fromEntries(
  Object.entries(CURRENCY_SYMBOLS).map(([code, symbol]) => [symbol, code])
);

function moneyCurrency(text) {
  const match = /^-?(\$|£|€|[A-Z]{3} ?)-?[\d,]*\.?\d+$/.exec(text);
  if (!match) return null;
  const currency = SYMBOL_CURRENCY[match[1]] ?? match[1].trim();
  return normaliseMoney(text, currency) === null ? null : currency;
}

const isPercent = (text) => /\d%$/.test(text) && parseNumberText(text.slice(0, -1)) !== null;

const VALUE_KINDS = [
  { test: (text) => /^(true|false)$/i.test(text), spec: () => ({ type: 'checkbox' }) },
  { test: isPercent, spec: () => ({ type: 'number', format: 'percent', unit: undefined }) },
  { test: (text) => normaliseDate(text) !== null, spec: () => ({ type: 'date' }) },
  { test: (text) => normaliseDateTime(text) !== null, spec: () => ({ type: 'datetime' }) },
  { test: (text) => normaliseTime(text) !== null, spec: () => ({ type: 'time' }) },
  {
    test: (text) => /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(text) && normaliseColour(text) !== null,
    spec: () => ({ type: 'color' }),
  },
];

function valuesSpec(texts) {
  if (!texts.length) return null;
  const currencies = new Set(texts.map(moneyCurrency));
  if (currencies.size === 1 && !currencies.has(null)) {
    return { type: 'money', currency: [...currencies][0] };
  }
  const kind = VALUE_KINDS.find(({ test }) => texts.every(test));
  return kind ? kind.spec() : null;
}

const REGION_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?:[T\s]+(\S.*))?$/;

function regionDate(text) {
  const match = REGION_DATE.exec(text);
  if (!match || (match[4].length === 2 && match[2] !== '/')) return null;
  return match;
}

export function localDayFirst() {
  try {
    const parts = new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
    }).formatToParts(new Date(2026, 11, 25));
    const order = parts
      .map(({ type }) => type)
      .filter((type) => type === 'day' || type === 'month');
    return order[0] === 'day';
  } catch {
    return true;
  }
}

function isoFromRegion([, first, , second, yearText, time], dayFirst) {
  const [day, month] = dayFirst ? [first, second] : [second, first];
  const short = Number(yearText);
  const year = yearText.length === 2 ? short + (short < 30 ? 2000 : 1900) : short;
  const date = normaliseDate(`${year}-${month}-${day}`);
  if (!date || time === undefined) return date;
  const clock = normaliseTime(time);
  return clock && `${date} ${clock}`;
}

export function regionDates(texts, dayFirst = localDayFirst) {
  const filled = texts.map((text) => text.trim()).filter((text) => text !== '');
  const matches = filled.map(regionDate);
  if (!matches.length || matches.some((match) => !match)) return null;
  const daysFirst = matches.some((match) => Number(match[1]) > 12);
  const monthsFirst = matches.some((match) => Number(match[3]) > 12);
  if (daysFirst && monthsFirst) return null;
  const order = daysFirst || (!monthsFirst && dayFirst());
  const converted = texts.map((text) =>
    text.trim() === '' ? text : isoFromRegion(regionDate(text.trim()), order)
  );
  return converted.some((text) => text === null) ? null : converted;
}

const looksLikeValue = (text) => {
  const trimmed = text.trim();
  if (trimmed === '') return false;
  return plainNumber(trimmed) || regionDate(trimmed) !== null || valuesSpec([trimmed]) !== null;
};

export function guessHeader(lines, existingColumns = []) {
  const first = lines[0];
  if (!first) return false;
  const names = first.map((cell) => unguard(cell).trim().toLowerCase());
  const existing = existingColumns.map((name) => String(name).trim().toLowerCase());
  if (existing.length && names.length === existing.length) {
    if (names.every((name, i) => name === existing[i])) return true;
  }
  if (first.some(looksLikeValue)) return false;
  const filled = names.filter((name) => name !== '');
  return filled.length > 0 && new Set(filled).size === filled.length;
}

export const columnName = (text) =>
  limitName(
    unguard(text ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim(),
    TABLE_COLUMN_NAME_MAX_LENGTH
  ).trim();

const UNIT_HEADER = /^(.*\S)\s*\(([^()]{1,12})\)$/;

function columnType(name, texts, existing) {
  const filled = texts.map((text) => text.trim()).filter((text) => text !== '');
  const [, base, unitText = ''] = UNIT_HEADER.exec(name) ?? [];
  const unit = unitText.trim();
  const known = existing.some(
    (spec) => spec?.type === 'number' && spec.name === base && spec.unit === unit
  );
  if (unit && (known || filled.every(plainNumber))) {
    return { name: base, spec: { type: 'number', format: undefined, unit } };
  }
  return { name, spec: valuesSpec(filled) };
}

export function isHeaderLine(line, names, specs = []) {
  if (!line?.length || line.length > names.length) return false;
  return line.every((cell, i) => {
    const text = columnName(cell).toLowerCase();
    const name = String(names[i]).trim();
    return text === name.toLowerCase() || text === headerText(name, specs[i]).toLowerCase();
  });
}

export function csvTable(lines, header, defaultName, maxRows = Infinity, existing = []) {
  const width = lines.reduce((widest, line) => Math.max(widest, line.length), 0);
  const head = header ? (lines[0] ?? []) : [];
  const body = header ? lines.slice(1) : lines;
  const rows = body
    .slice(0, maxRows)
    .map((line) => Array.from({ length: width }, (_, i) => unguard(line[i] ?? '')));
  const dated = Array.from({ length: width }, (_, i) => regionDates(rows.map((row) => row[i])));
  const found = Array.from({ length: width }, (_, i) =>
    columnType(columnName(head[i]), dated[i] ?? rows.map((row) => row[i]), existing)
  );
  const columns = found.map(({ name }, i) => name || defaultName(i));
  const types = found.map(({ spec }) => spec);
  return { columns, rows, types, dated, moreRows: body.length > maxRows };
}
