import { normaliseColourInput } from '../blocks/colourvalidation.js';
import { normaliseEmoji } from '../blocks/emoji.js';
import { limitName } from '../blocks/nameLength.js';
import { materialNames, TABLE_COLUMN_NAME_MAX_LENGTH, TABLE_CSV_MAX_BYTES } from '../config.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

function allTables() {
  flock.tables ??= new Map();
  return flock.tables;
}

const movedKeys = new Map();

function resolveTable(ref) {
  const tables = flock?.tables;
  if (!tables || typeof ref !== 'string') return null;
  return tables.get(ref) ?? tables.get(movedKeys.get(ref)) ?? null;
}

const BLOCK_KEY = /^(.+)__[!#$%()*+,\-./:;=?@[\]^`{|}~\w]{20}$/;

export function tableKey(name, blockId) {
  return `${name}__${blockId}`;
}

export function tableLabel(ref) {
  const table = resolveTable(ref);
  if (table?.name) return table.name;
  return BLOCK_KEY.exec(String(ref))?.[1] ?? String(ref);
}

const tableObservers = new Set();
const editObservers = new Set();
let pendingChanges = null;
let pendingEdits = null;

export function observeTables(callback) {
  tableObservers.add(callback);
  return () => tableObservers.delete(callback);
}

export function observeTableEdits(callback) {
  editObservers.add(callback);
  return () => editObservers.delete(callback);
}

export function liveTable(ref) {
  return resolveTable(ref);
}

const tableLoaders = new Set();

export function setTableLoader(loader) {
  tableLoaders.add(loader);
  return () => tableLoaders.delete(loader);
}

export function resetTables() {
  flock.tables = new Map();
  movedKeys.clear();
  for (const loader of [...tableLoaders]) loader();
  changed(null);
}

export function registerTable(key, table) {
  const tables = allTables();
  if (tables.get(key) === table) return;
  tables.set(key, table);
  changed(key);
}

export function tableChanged(table) {
  for (const [key, entry] of allTables()) if (entry === table) changed(key);
}

const renameObservers = new Set();

export function observeTableRenames(callback) {
  renameObservers.add(callback);
  return () => renameObservers.delete(callback);
}

export function removeTable(key) {
  const tables = allTables();
  const table = tables.get(key);
  if (!table) return;
  tables.delete(key);
  changed(key);
}

function renamedKey(key, from, to) {
  if (key === from) return to;
  return key.startsWith(`${from}__`) && BLOCK_KEY.test(key)
    ? `${to}${key.slice(from.length)}`
    : key;
}

export function renameTable(from, to) {
  if (from === to || typeof to !== 'string' || to === '') return false;
  const tables = allTables();
  const moves = [...tables]
    .filter(([key, table]) => key === from || table.name === from)
    .map(([key, table]) => [key, renamedKey(key, from, to), table]);
  if (!moves.length || moves.some(([key, moved]) => moved !== key && tables.has(moved))) {
    return false;
  }
  const renames = [];
  for (const [key, moved, table] of moves) {
    table.name = to;
    if (moved === key) continue;
    tables.delete(key);
    tables.set(moved, table);
    for (const [old, target] of movedKeys) if (target === key) movedKeys.set(old, moved);
    movedKeys.set(key, moved);
    renames.push([key, moved]);
  }
  for (const [old, moved] of renames) {
    for (const callback of [...renameObservers]) {
      try {
        callback(old, moved);
      } catch (error) {
        console.error(error);
      }
    }
    changed(old);
    changed(moved);
  }
  return true;
}

function flushChanges() {
  const names = pendingChanges ?? new Set();
  const edited = pendingEdits ?? new Set();
  pendingChanges = null;
  pendingEdits = null;
  for (const callback of [...editObservers]) {
    for (const table of edited) {
      try {
        callback(table);
      } catch (error) {
        console.error(error);
      }
    }
  }
  for (const callback of [...tableObservers]) {
    for (const name of names) {
      try {
        callback(name);
      } catch (error) {
        console.error(error);
      }
    }
  }
}

function schedule() {
  if (!pendingChanges && !pendingEdits) queueMicrotask(flushChanges);
}

function changed(name) {
  if (tableObservers.size === 0) return;
  schedule();
  pendingChanges ??= new Set();
  pendingChanges.add(name);
  const table = name === null ? null : resolveTable(name);
  if (table?.name && table.name !== name) pendingChanges.add(table.name);
}

function edited(name) {
  const table = resolveTable(name);
  if (!table || editObservers.size === 0) return;
  schedule();
  pendingEdits ??= new Set();
  pendingEdits.add(table);
}

export const CSV_LIMITS = { bytes: TABLE_CSV_MAX_BYTES, columns: 20, cell: 1000 };

export function cellValue(value) {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  return '';
}

function report(api, key, values) {
  const shown =
    values?.table === undefined ? values : { ...values, table: tableLabel(values.table) };
  flock.reportBlockError({ api, key, values: shown });
}

function findTable(api, name) {
  if (typeof name !== 'string' || name === '') {
    report(api, 'table_not_made');
    return null;
  }
  const table = resolveTable(name);
  if (!table) report(api, 'table_not_found', { table: name });
  return table ?? null;
}

export function tableContents(api, name) {
  const table = findTable(api, name);
  return { columns: table?.columns ?? [], rows: table?.rows ?? [] };
}

const limitColumnName = (name) => limitName(String(name), TABLE_COLUMN_NAME_MAX_LENGTH);

export function columnIndex(columns, column) {
  const index = columns.indexOf(String(column));
  return index === -1 ? columns.indexOf(limitColumnName(column)) : index;
}

function findColumn(api, table, name, column) {
  const index = columnIndex(table.columns, column);
  if (index === -1) report(api, 'table_column_not_found', { table: name, column: String(column) });
  return index;
}

function findRow(api, table, name, row) {
  const number = Number(row);
  if (Number.isInteger(number) && number >= 1 && number <= table.rows.length) return number - 1;
  const count = table.rows.length;
  if (number === 0) {
    report(api, 'table_row_header', { table: name });
  } else if (count === 0) {
    report(api, 'table_no_rows', { table: name, row: String(row) });
  } else if (count === 1) {
    report(api, 'table_row_out_of_range_one', { table: name, row: String(row) });
  } else {
    report(api, 'table_row_out_of_range', {
      table: name,
      count,
      row: String(row),
    });
  }
  return -1;
}

export function findTableCell(api, name, row, column) {
  const table = findTable(api, name);
  if (!table) return null;
  const r = findRow(api, table, name, row);
  const c = findColumn(api, table, name, column);
  return r === -1 || c === -1 ? null : { value: table.rows[r][c], spec: table.specs[c] };
}

function rowOf(name, table, r) {
  return Object.freeze(
    Object.assign(Object.create(null), {
      table: name,
      number: r + 1,
      columns: Object.freeze([...table.columns]),
      values: Object.freeze([...table.rows[r]]),
    })
  );
}

export function cellNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

const textOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareCells(a, b) {
  const x = cellNumber(a);
  const y = cellNumber(b);
  if (x !== null && y !== null) return x - y;
  if (x !== null) return -1;
  if (y !== null) return 1;
  return textOrder.compare(String(a), String(b));
}

export const COLUMN_TYPES = [
  'text',
  'number',
  'money',
  'date',
  'time',
  'datetime',
  'category',
  'color',
  'emoji',
  'checkbox',
  'material',
];

export const NUMBER_FORMATS = ['percent', 'tally'];
export const DECIMAL_PLACES = [0, 1, 2, 3];
export const UNIT_LENGTH = 12;

export function columnSpec(column) {
  if (column === null || typeof column !== 'object' || Array.isArray(column)) {
    return { name: String(cellValue(column)), type: null };
  }
  const name = String(cellValue(column.name));
  const type = COLUMN_TYPES.includes(column.type) ? column.type : null;
  if (type === 'category') {
    const values = Array.isArray(column.values) ? column.values : [];
    return { name, type, values: [...new Set(values.map((v) => String(cellValue(v))))] };
  }
  if (type === 'money') {
    const currency = String(column.currency ?? '').toUpperCase();
    return { name, type, currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD' };
  }
  if (type === 'number') {
    const spec = { name, type };
    if (NUMBER_FORMATS.includes(column.format)) spec.format = column.format;
    if (spec.format !== 'tally' && DECIMAL_PLACES.includes(column.places)) {
      spec.places = column.places;
    }
    const unit = String(column.unit ?? '')
      .trim()
      .slice(0, UNIT_LENGTH);
    if (!spec.format && unit) spec.unit = unit;
    return spec;
  }
  return { name, type };
}

export function normaliseDate(value) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value).trim());
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${match[1]}-${pad(month)}-${pad(day)}`;
}

export function normaliseTime(value) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(String(value).trim());
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] === undefined ? null : Number(match[3]);
  const half = match[4]?.[0].toLowerCase();
  if (half) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (half === 'p' ? 12 : 0);
  }
  if (hours > 23 || minutes > 59 || (seconds ?? 0) > 59) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}${seconds === null ? '' : `:${pad(seconds)}`}`;
}

export function normaliseDateTime(value) {
  const match = /^(\S+)[T\s]+(\S.*)$/i.exec(String(value).trim());
  if (!match) return null;
  const date = normaliseDate(match[1]);
  const time = normaliseTime(match[2]);
  return date && time ? `${date} ${time}` : null;
}

export function parseNumberText(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const stripped = value.replace(/[\s,]/g, '');
  if (stripped === '') return null;
  const number = Number(stripped);
  return Number.isFinite(number) ? number : null;
}

function numberSuffix(spec) {
  return spec?.format === 'percent' ? '%' : (spec?.unit ?? '');
}

function parseNumberCell(value, suffix) {
  const whole = parseNumberText(value);
  if (whole !== null || !suffix || typeof value !== 'string') return whole;
  const text = value.trim();
  const end = text.length - suffix.length;
  const marked = end >= 0 && text.slice(end).toLowerCase() === suffix.toLowerCase();
  return parseNumberText(marked ? text.slice(0, end) : value);
}

function fixedText(number, places) {
  const text = new Intl.NumberFormat('en', {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
    useGrouping: false,
  }).format(number);
  return /^-0(\.0*)?$/.test(text) ? text.slice(1) : text;
}

function significantText(number) {
  if (typeof number !== 'number' || Number.isInteger(number)) return String(number);
  return String(Number(number.toPrecision(15)));
}

export function numberText(spec, value) {
  const text = spec?.places == null ? significantText(value) : fixedText(value, spec.places);
  const suffix = numberSuffix(spec);
  if (!suffix) return text;
  return suffix === '%' || suffix === '°' ? `${text}${suffix}` : `${text} ${suffix}`;
}

export function currencyDigits(currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits;
  } catch {
    return 2;
  }
}

export function normaliseMoney(value, currency) {
  const text = typeof value === 'string' ? value.replace(/[\s,]/g, '') : value;
  const amount =
    typeof text === 'string'
      ? parseNumberText(
          text.replace(/^(-?)[^\d.-]{1,3}(?=[\d.])/, '$1').replace(/(?<=[\d.])[^\d.]{1,3}$/, '')
        )
      : parseNumberText(text);
  if (amount === null) return null;
  return roundDecimal(amount, currencyDigits(currency));
}

function roundDecimal(amount, digits) {
  const shifted = Math.round(Number(`${Math.abs(amount)}e${digits}`));
  const rounded = Number(`${shifted}e-${digits}`);
  if (!Number.isFinite(rounded)) return Math.round(amount * 10 ** digits) / 10 ** digits;
  return amount < 0 ? -rounded : rounded;
}

export function normaliseColour(value) {
  const colour = normaliseColourInput(String(value));
  return colour && /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(colour) ? colour.toLowerCase() : colour;
}

const MATERIALS = materialNames.map((name) => name.replace(/\.png$/i, ''));

export function normaliseMaterial(value) {
  const text = String(value)
    .trim()
    .replace(/\.png$/i, '')
    .toLowerCase();
  return MATERIALS.find((name) => name.toLowerCase() === text) ?? null;
}

export const materialFile = (value) => {
  const name = normaliseMaterial(value);
  return name ? `${name}.png` : null;
};

export const materialChoices = () => [...MATERIALS];

const TICKED = new Set(['true', 'yes', 'y', 't', '1', 'x', '✓', '✔', '☑', '✅']);
const UNTICKED = new Set(['false', 'no', 'n', 'f', '0', '', '☐']);

export function normaliseCheckbox(value) {
  if (typeof value === 'boolean') return value;
  const text = String(value).replace(/️/g, '').trim().toLowerCase();
  if (TICKED.has(text)) return true;
  if (UNTICKED.has(text)) return false;
  return null;
}

export function typedCell(spec, value) {
  const cell = cellValue(value);
  const type = spec?.type;
  if (type === 'checkbox') {
    const ticked = normaliseCheckbox(cell);
    return ticked === null ? { value: cell, ok: false } : { value: ticked, ok: true };
  }
  if (!type || cell === '') return { value: cell, ok: true };
  if (type === 'text') return { value: String(cell), ok: true };
  const checks = {
    number: (v) => parseNumberCell(v, numberSuffix(spec)),
    money: (v) => normaliseMoney(v, spec.currency),
    date: normaliseDate,
    time: normaliseTime,
    datetime: normaliseDateTime,
    color: normaliseColour,
    emoji: normaliseEmoji,
    material: normaliseMaterial,
  };
  if (checks[type]) {
    const result = checks[type](cell);
    return result === null ? { value: cell, ok: false } : { value: result, ok: true };
  }
  const text = String(cell).trim();
  const values = spec.values ?? [];
  if (values.length === 0) return { value: String(cell), ok: true };
  const match =
    values.find((v) => v === String(cell)) ??
    values.find((v) => v.toLowerCase() === text.toLowerCase());
  return match === undefined ? { value: cell, ok: false } : { value: match, ok: true };
}

export const blankCell = (spec) => typedCell(spec, '').value;

function colourHue(value) {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(String(value));
  if (!hex) return null;
  const [r, g, b] = hex.slice(1).map((part) => parseInt(part, 16) / 255);
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range === 0) return 361 - max;
  const hue =
    max === r ? ((g - b) / range) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return (hue * 60 + 360) % 360;
}

function typedOrder(spec) {
  if (spec?.type === 'text') return (a, b) => textOrder.compare(String(a), String(b));
  if (spec?.type === 'category' && spec.values.length) {
    const ranks = new Map(spec.values.map((value, i) => [value, i]));
    const rank = (v) => ranks.get(v) ?? spec.values.length;
    return (a, b) => rank(a) - rank(b) || compareCells(a, b);
  }
  if (spec?.type === 'color') {
    return (a, b) => {
      const x = colourHue(a);
      const y = colourHue(b);
      if (x !== null && y !== null) return x - y;
      if (x !== null) return -1;
      if (y !== null) return 1;
      return compareCells(a, b);
    };
  }
  return compareCells;
}

export const SORT_ORDERS = ['ASCENDING', 'DESCENDING'];

const isBlank = (value) => value === '' || value == null;

export function columnOrder(spec, order) {
  const compare = typedOrder(spec);
  const direction = order === 'DESCENDING' ? -1 : 1;
  return (a, b) => isBlank(a) - isBlank(b) || (isBlank(a) ? 0 : direction * compare(a, b));
}

export function sortRows(rows, column, spec, order) {
  const compare = columnOrder(spec, order);
  return rows.sort((a, b) => compare(a[column], b[column]));
}

export function rowsInOrder(rows, column, spec, order) {
  const compare = columnOrder(spec, order);
  for (let i = 1; i < rows.length; i++) {
    if (compare(rows[i - 1][column], rows[i][column]) > 0) return false;
  }
  return true;
}

export function uniqueColumnNames(columns, onRenamed = () => {}) {
  const result = [];
  for (const column of Array.isArray(columns) ? columns : []) {
    const base = columnSpec(column).name;
    let unique = base;
    for (let n = 2; result.includes(unique); n++) unique = `${base} ${n}`;
    if (unique !== base) onRenamed(base, unique);
    result.push(unique);
  }
  return result;
}

function rowFrom(api, name, table, values) {
  const given = Array.isArray(values) ? values : [values];
  const count = table.columns.length;
  if (given.length !== count) {
    report(api, 'table_row_length', { table: name, given: given.length, count });
  }
  return table.columns.map((_, c) =>
    c < given.length ? typed(api, name, table, c, given[c]) : blankCell(table.specs[c])
  );
}

function appendColumn(api, name, table, column, values, type) {
  const columns = uniqueColumns(api, name, [...table.columns, column]);
  const count = table.rows.length;
  const given = values === undefined ? null : Array.isArray(values) ? values : [values];
  if (given && given.length !== count) {
    report(api, 'table_column_length', { table: name, given: given.length, count });
  }
  table.columns = columns;
  const kind = type && typeof type === 'object' ? type : columnSpec(column);
  table.specs.push(columnSpec({ ...kind, name: columns.at(-1) }));
  const c = columns.length - 1;
  table.rows.forEach((row, i) =>
    row.push(
      given && i < given.length ? typed(api, name, table, c, given[i]) : blankCell(table.specs[c])
    )
  );
  return columns.at(-1);
}

function typed(api, name, table, c, value) {
  const spec = table.specs[c];
  const result = typedCell(spec, value);
  if (!result.ok) {
    report(api, `table_value_not_${spec.type}`, {
      table: name,
      column: table.columns[c],
      value: String(result.value),
      values: (spec.values ?? []).join(', '),
    });
  }
  return result.value;
}

function uniqueColumns(api, name, columns) {
  return uniqueColumnNames(columns, (column, renamed) =>
    report(api, 'table_duplicate_column', { table: name, column, renamed })
  );
}

export const flockTables = {
  createTable(name, columns, rows, types) {
    if (typeof name !== 'string' || name === '') return '';
    const given = Array.isArray(columns) ? columns : [];
    const names = uniqueColumns('createTable', name, given);
    const pairs = Array.isArray(types)
      ? types.filter((entry) => Array.isArray(entry) && entry.length === 2)
      : types && typeof types === 'object'
        ? Object.entries(types)
        : [];
    const typed = new Map(pairs);
    const typeOf = (column) => {
      const spec = typed.get(column);
      return spec && typeof spec === 'object' ? spec : null;
    };
    const specs = names.map((column, i) =>
      columnSpec({ ...(typeOf(column) ?? columnSpec(given[i])), name: column })
    );
    const table = { name, columns: names, specs, rows: [] };
    allTables().set(name, table);
    if (Array.isArray(rows)) {
      for (const values of rows) table.rows.push(rowFrom('createTable', name, table, values));
    }
    return name;
  },
  useTable(name, key) {
    if (typeof name !== 'string' || name === '' || typeof key !== 'string') return '';
    const current = allTables().has(key) ? key : movedKeys.get(key);
    if (!allTables().has(current)) {
      report('useTable', 'table_not_found', { table: name });
      return key;
    }
    return current;
  },
  copyTable(name, source, key = name) {
    if (typeof name !== 'string' || name === '' || typeof key !== 'string') return '';
    const from = findTable('copyTable', source);
    allTables().set(key, {
      name,
      columns: [...(from?.columns ?? [])],
      specs: structuredClone(from?.specs ?? []),
      rows: (from?.rows ?? []).map((row) => [...row]),
    });
    return key;
  },
  addTableRow(name, values) {
    const table = findTable('addTableRow', name);
    if (!table) return;
    table.rows.push(rowFrom('addTableRow', name, table, values));
  },
  insertTableRow(name, row, values) {
    const table = findTable('insertTableRow', name);
    if (!table) return;
    const number = Number(row);
    if (Number.isInteger(number) && number >= 1 && number <= table.rows.length + 1) {
      table.rows.splice(number - 1, 0, rowFrom('insertTableRow', name, table, values));
    } else {
      findRow('insertTableRow', table, name, row);
    }
  },
  setTableRow(name, row, values) {
    const table = findTable('setTableRow', name);
    if (!table) return;
    const r = findRow('setTableRow', table, name, row);
    if (r === -1) return;
    table.rows[r] = rowFrom('setTableRow', name, table, values);
  },
  addTableColumn(name, column, values, type) {
    const table = findTable('addTableColumn', name);
    const spec = columnSpec(column);
    column = { ...spec, name: limitColumnName(spec.name) };
    if (!table || table.columns.includes(column.name)) return;
    appendColumn('addTableColumn', name, table, column, values, type);
  },
  deleteTableColumn(name, column) {
    const table = findTable('deleteTableColumn', name);
    if (!table) return;
    const c = findColumn('deleteTableColumn', table, name, column);
    if (c === -1) return;
    table.columns.splice(c, 1);
    table.specs.splice(c, 1);
    for (const row of table.rows) row.splice(c, 1);
  },
  deleteTableRow(name, row) {
    const table = findTable('deleteTableRow', name);
    if (!table) return;
    const r = findRow('deleteTableRow', table, name, row);
    if (r !== -1) table.rows.splice(r, 1);
  },
  deleteAllTableRows(name) {
    const table = findTable('deleteAllTableRows', name);
    if (table) table.rows = [];
  },
  getTableValue(name, row, column) {
    const cell = findTableCell('getTableValue', name, row, column);
    return cell ? cell.value : '';
  },
  setTableValue(name, row, column, value) {
    const table = findTable('setTableValue', name);
    if (!table) return;
    const r = findRow('setTableValue', table, name, row);
    const c = findColumn('setTableValue', table, name, column);
    if (r === -1 || c === -1) return;
    table.rows[r][c] = typed('setTableValue', name, table, c, value);
  },
  setTableColumn(name, column, values) {
    const table = findTable('setTableColumn', name);
    if (!table) return;
    const c = findColumn('setTableColumn', table, name, column);
    if (c === -1) return;
    const given = Array.isArray(values) ? values : [values];
    const count = table.rows.length;
    if (given.length !== count) {
      report('setTableColumn', 'table_column_length', { table: name, given: given.length, count });
    }
    table.rows.forEach((row, i) => {
      row[c] =
        i < given.length
          ? typed('setTableColumn', name, table, c, given[i])
          : blankCell(table.specs[c]);
    });
  },
  getTableColumn(name, column) {
    const table = findTable('getTableColumn', name);
    if (!table) return [];
    const c = findColumn('getTableColumn', table, name, column);
    return c === -1 ? [] : table.rows.map((row) => row[c]);
  },
  getTableColumnNames(name) {
    const table = findTable('getTableColumnNames', name);
    return table ? [...table.columns] : [];
  },
  getTableRow(name, row) {
    const table = findTable('getTableRow', name);
    if (!table) return '';
    const r = findRow('getTableRow', table, name, row);
    return r === -1 ? '' : rowOf(name, table, r);
  },
  pickTableRow(name, which) {
    const table = findTable('pickTableRow', name);
    if (!table) return '';
    const count = table.rows.length;
    if (count === 0) {
      report('pickTableRow', 'table_empty', { table: name });
      return '';
    }
    const picks = { first: 0, last: count - 1 };
    const r = Object.hasOwn(picks, which) ? picks[which] : Math.floor(Math.random() * count);
    return rowOf(name, table, r);
  },
  findTableRow(name, column, value, which = 'first') {
    const table = findTable('findTableRow', name);
    if (!table) return -1;
    const c = findColumn('findTableRow', table, name, column);
    if (c === -1) return -1;
    const spec = table.specs[c];
    const wanted = String(
      spec?.type === 'checkbox' ? typedCell(spec, value).value : cellValue(value)
    );
    const matches = (row) => String(row[c]) === wanted;
    const index =
      which === 'last' ? table.rows.findLastIndex(matches) : table.rows.findIndex(matches);
    return index === -1 ? -1 : index + 1;
  },
  sortTable(name, column, order) {
    const table = findTable('sortTable', name);
    if (!table) return;
    const c = findColumn('sortTable', table, name, column);
    if (c === -1) return;
    sortRows(table.rows, c, table.specs[c], order);
  },
  shuffleTable(name) {
    const table = findTable('shuffleTable', name);
    if (!table) return;
    const rows = table.rows;
    for (let i = rows.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rows[i], rows[j]] = [rows[j], rows[i]];
    }
  },
  getRowValue(row, column) {
    if (!checkRow('getRowValue', row)) return '';
    const index = columnIndex(row.columns, column);
    if (index === -1) {
      report('getRowValue', 'table_column_not_found', { table: row.table, column: String(column) });
      return '';
    }
    return row.values[index];
  },
  getRowValues(row) {
    return checkRow('getRowValues', row) ? [...row.values] : [];
  },
  getTableRowCount(name) {
    const table = findTable('getTableRowCount', name);
    return table ? table.rows.length : 0;
  },
};

const EDITS = new Set([
  'addTableRow',
  'insertTableRow',
  'setTableRow',
  'addTableColumn',
  'deleteTableColumn',
  'deleteTableRow',
  'deleteAllTableRows',
  'setTableValue',
  'setTableColumn',
  'sortTable',
  'shuffleTable',
]);

for (const key of [
  'createTable',
  'copyTable',
  'addTableRow',
  'insertTableRow',
  'setTableRow',
  'addTableColumn',
  'deleteTableColumn',
  'deleteTableRow',
  'deleteAllTableRows',
  'setTableValue',
  'setTableColumn',
  'sortTable',
  'shuffleTable',
]) {
  const method = flockTables[key];
  flockTables[key] = function (name, ...rest) {
    const result = method.call(this, name, ...rest);
    changed(typeof result === 'string' && result !== '' && !EDITS.has(key) ? result : name);
    if (EDITS.has(key)) edited(name);
    return result;
  };
}

export function isTableRow(value) {
  return (
    value != null &&
    typeof value === 'object' &&
    typeof value.table === 'string' &&
    Number.isInteger(value.number) &&
    Array.isArray(value.columns) &&
    Array.isArray(value.values)
  );
}

export function tableRowText(row) {
  return row.columns.map((column, i) => `${column}: ${row.values[i]}`).join(', ');
}

function checkRow(api, row) {
  if (isTableRow(row)) return true;
  if (row !== '' && row != null) report(api, 'table_not_a_row');
  return false;
}
