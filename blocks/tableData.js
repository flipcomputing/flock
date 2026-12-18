import * as Blockly from 'blockly';
import {
  COLUMN_TYPES,
  DECIMAL_PLACES,
  CSV_LIMITS,
  NUMBER_FORMATS,
  SORT_ORDERS,
  blankCell,
  cellValue,
  columnSpec,
  sortRows,
  tableChanged,
  typedCell,
  uniqueColumnNames,
} from '../api/tables.js';
import { TABLE_CATEGORY_MAX_VALUES } from '../config.js';
import { translate } from '../main/translation.js';

export const CURRENCY_SYMBOLS = { USD: '$', GBP: '£', EUR: '€' };
export const CURRENCIES = Object.keys(CURRENCY_SYMBOLS);

export function currencyOptions() {
  return CURRENCIES.map((code) => [CURRENCY_SYMBOLS[code], code]);
}

export const BASE_TYPES = ['', ...COLUMN_TYPES.map((type) => type.toUpperCase())];

export const baseTypeName = (value) =>
  translate(`table_column_type_${value.toLowerCase() || 'any'}`);

export const moneyTypeName = (currency) =>
  translate('table_column_type_money_in').replace('%1', CURRENCY_SYMBOLS[currency] ?? currency);

export function columnTypeChoices() {
  return BASE_TYPES.flatMap((type) => {
    if (type === 'MONEY') {
      return CURRENCIES.map((code) => [moneyTypeName(code), `MONEY_${code}`]);
    }
    if (type === 'NUMBER') {
      return [
        [baseTypeName(type), type],
        ...NUMBER_FORMATS.map((format) => [
          translate(`table_column_type_${format}`),
          `NUMBER_${format.toUpperCase()}`,
        ]),
      ];
    }
    return [[baseTypeName(type), type || 'ANY']];
  });
}

export const PLACES_ANY = 'ANY';

export function placesChoices() {
  return [
    [translate('table_number_places_any'), PLACES_ANY],
    ...DECIMAL_PLACES.map((n) => [translate(`table_number_places_${n}`), String(n)]),
  ];
}

export function columnTypeChoice(choice, places = PLACES_ANY, unit = '') {
  const [type, detail] = String(choice ?? '').split('_');
  if (type === 'MONEY' && CURRENCIES.includes(detail)) return { type: 'money', currency: detail };
  const name = type.toLowerCase();
  if (name === 'number') {
    const format = detail?.toLowerCase();
    if (detail && !NUMBER_FORMATS.includes(format)) return null;
    const given = places === PLACES_ANY || places == null ? undefined : Number(places);
    const spec = columnSpec({ name: '', type: name, format, places: given, unit: unit ?? '' });
    delete spec.name;
    return spec;
  }
  return !detail && COLUMN_TYPES.includes(name) ? { type: name } : null;
}

const PLAIN_CONVERSIONS = ['INT', 'FLOAT', 'TEXT', 'BOOLEAN', 'BINARY', 'HEX'];
const NOT_CONVERTED = new Set(['ANY', 'TEXT', 'NUMBER', 'CATEGORY', 'CHECKBOX', 'NUMBER_TALLY']);

export const convertDataChoices = () =>
  columnTypeChoices().filter(([, value]) => !NOT_CONVERTED.has(value));

export function convertCall(type, as, places, unit) {
  const text = as === 'TEXT';
  if (type === 'FLOAT' && text) {
    return ['convertTo', [columnTypeChoice('NUMBER', places, unit), true]];
  }
  if (PLAIN_CONVERSIONS.includes(type)) return ['toNumber', [type]];
  const spec = columnTypeChoice(type, text ? places : PLACES_ANY, text ? unit : '');
  return spec ? ['convertTo', [spec, text]] : ['toNumber', ['FLOAT']];
}

export const convertBlockCall = (block) =>
  convertCall(
    block.getFieldValue('TYPE'),
    block.getFieldValue('AS'),
    block.getFieldValue('PLACES'),
    block.getFieldValue('UNIT')
  );

export const addedColumnType = (block) =>
  columnTypeChoice(
    block.getFieldValue('TYPE'),
    block.getFieldValue('PLACES'),
    block.getFieldValue('UNIT')
  );

export function formatMoney(amount, currency) {
  const symbol = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits;
  const text = new Intl.NumberFormat('en', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.abs(amount));
  return `${amount < 0 ? '-' : ''}${symbol}${text}`;
}

const fillPlaceholders = (key, values) =>
  translate(key).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match);

export function typeProblem(table, spec, value) {
  if (!spec?.type) return null;
  const result = typedCell(spec, value);
  if (result.ok) return null;
  return fillPlaceholders(`table_value_not_${spec.type}`, {
    table,
    column: spec.name,
    value: String(result.value),
    values: (spec.values ?? []).join(', '),
  });
}

export function blockTable(block) {
  block.table_ ??= { name: '', columns: [], specs: [], rows: [] };
  return block.table_;
}

function setOwn(object, key, value) {
  Object.defineProperty(object, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

const typeOf = (types, name) => (Object.hasOwn(types, name) ? types[name] : undefined);

export function cellFromText(text, spec = null) {
  if (spec?.type) return typedCell(spec, String(text)).value;
  const trimmed = String(text).trim();
  const number = Number(trimmed);
  if (trimmed !== '' && Number.isFinite(number) && String(number) === trimmed) return number;
  return String(text);
}

let startDataWrites = 0;

const specsFor = (columns, types) =>
  columns.map((name) => columnSpec({ ...typeOf(types, name), name }));

function setStartData(block, { columns, rows, types }) {
  const table = blockTable(block);
  table.columns = columns;
  table.specs = specsFor(columns, types);
  table.rows = rows;
  block.tableDataVersion_ = ++startDataWrites;
  tableChanged(table);
}

export function startDataVersion(block) {
  block.tableDataVersion_ ??= ++startDataWrites;
  return block.tableDataVersion_;
}

export function startData(block) {
  const table = blockTable(block);
  return { columns: table.columns, rows: table.rows, types: typesFromSpecs(table.specs) };
}

function typeState(spec) {
  const state = columnSpec({ ...spec, name: '' });
  delete state.name;
  return state.type ? state : null;
}

let savedRowLimit = Infinity;

export function withSavedRowLimit(limit, save) {
  const before = savedRowLimit;
  savedRowLimit = limit;
  try {
    return save();
  } finally {
    savedRowLimit = before;
  }
}

export function saveStartData(block) {
  const { columns, rows, types } = startData(block);
  const hasTypes = Object.keys(types).length > 0;
  if (!columns.length && !rows.length && !hasTypes) return null;
  return {
    columns: [...columns],
    rows: rows.slice(0, savedRowLimit).map((row) => [...row]),
    ...(hasTypes && { types: structuredClone(Object.entries(types)) }),
  };
}

function loadedCell(value) {
  const cell = cellValue(value);
  return typeof cell === 'string' ? cell.slice(0, CSV_LIMITS.cell) : cell;
}

export function loadStartData(block, state) {
  const columns = uniqueColumnNames(
    Array.isArray(state?.columns)
      ? state.columns.slice(0, CSV_LIMITS.columns).map((name) => String(name).slice(0, CSV_LIMITS.cell))
      : []
  );
  const rows = Array.isArray(state?.rows)
    ? state.rows.map((row) =>
        Array.isArray(row) ? row.slice(0, columns.length).map(loadedCell) : []
      )
    : [];
  const types = {};
  const entries = Array.isArray(state?.types)
    ? state.types.filter((entry) => Array.isArray(entry) && entry.length === 2)
    : state?.types && typeof state.types === 'object'
      ? Object.entries(state.types)
      : [];
  for (const [name, spec] of entries) {
    const kept = typeState(spec);
    if (kept) setOwn(types, String(name), kept);
  }
  const specs = specsFor(columns, types);
  const typedRows = rows.map((row) => specs.map((spec, c) => typedCell(spec, row[c] ?? '').value));
  setStartData(block, { columns, rows: typedRows, types });
}

export function startColumns(block) {
  return [...startData(block).columns];
}

export function columnTypeFor(block, name) {
  return columnSpec({ ...typeOf(startData(block).types, name), name });
}

export function startColumnSpecs(block) {
  return startColumns(block).map((name) => columnTypeFor(block, name));
}

export function startRows(block, columns = startColumns(block)) {
  const data = startData(block);
  const from = columns.map((name) => data.columns.indexOf(name));
  return data.rows.map((row) => from.map((i) => (i === -1 ? '' : (row[i] ?? ''))));
}

function inGroup(action) {
  const outer = Blockly.Events.getGroup();
  if (!outer) Blockly.Events.setGroup(true);
  try {
    return action();
  } finally {
    if (!outer) Blockly.Events.setGroup(false);
  }
}

const sameRow = (a, b) =>
  a === b || (a.length === b.length && a.every((cell, i) => Object.is(cell, b[i])));

const sameList = (a, b) => a.length === b.length && a.every((item, i) => Object.is(item, b[i]));

const typesText = (types) => JSON.stringify(Object.entries(types));

const copyRows = (rows) => rows.map((row) => [...row]);

function rowsDiff(before, after) {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && sameRow(before[start], after[start])) start++;
  let end = 0;
  while (
    end < shorter - start &&
    sameRow(before[before.length - 1 - end], after[after.length - 1 - end])
  ) {
    end++;
  }
  const removed = before.slice(start, before.length - end);
  const added = after.slice(start, after.length - end);
  if (!removed.length && !added.length) return null;
  return { start, removed: copyRows(removed), added: copyRows(added) };
}

function startDataDiff(before, after) {
  const diff = {};
  if (!sameList(before.columns, after.columns)) {
    diff.columns = { before: [...before.columns], after: [...after.columns] };
  }
  if (typesText(before.types) !== typesText(after.types)) {
    diff.types = { before: structuredClone(before.types), after: structuredClone(after.types) };
  }
  const rows = rowsDiff(before.rows, after.rows);
  if (rows) diff.rows = rows;
  if (diff.columns && after.renames?.length) diff.columns.renames = after.renames;
  return Object.keys(diff).length ? diff : null;
}

function applyStartDataDiff(block, diff, forward) {
  const data = startData(block);
  const side = forward ? 'after' : 'before';
  const columns = diff.columns ? [...diff.columns[side]] : data.columns;
  const types = diff.types ? structuredClone(diff.types[side]) : data.types;
  let rows = data.rows;
  if (diff.rows) {
    const { start, removed, added } = diff.rows;
    const [out, into] = forward ? [removed, added] : [added, removed];
    rows = rows.slice(0, start).concat(copyRows(into), rows.slice(start + out.length));
  }
  setStartData(block, { columns, rows, types });
  block.updateSummary_?.();
}

let startDataEventCount = 0;

class StartDataChange extends Blockly.Events.BlockChange {
  constructor(block, diff) {
    super(block, 'mutation', block && `start_data_${++startDataEventCount}`, null, null);
    this.diff = diff;
  }

  isNull() {
    return !this.diff;
  }

  run(forward) {
    const block = this.getEventWorkspace_().getBlockById(this.blockId);
    if (!block) return;
    applyStartDataDiff(block, this.diff, forward);
    Blockly.Events.fire(new StartDataChange(block, forward ? this.diff : reversed(this.diff)));
  }
}

function reversed(diff) {
  const flip = (pair) => pair && { before: pair.after, after: pair.before };
  const result = {};
  if (diff.columns) {
    result.columns = flip(diff.columns);
    if (diff.columns.renames) {
      result.columns.renames = diff.columns.renames.map(([from, to]) => [to, from]);
    }
  }
  if (diff.types) result.types = flip(diff.types);
  if (diff.rows) {
    result.rows = { start: diff.rows.start, removed: diff.rows.added, added: diff.rows.removed };
  }
  return result;
}

const storedListeners = new Set();

export function onTableDataStored(callback) {
  storedListeners.add(callback);
  return () => storedListeners.delete(callback);
}

function typesFromSpecs(specs) {
  const types = {};
  for (const spec of specs) {
    const kept = spec?.type && typeState(spec);
    if (kept) setOwn(types, String(spec.name), kept);
  }
  return types;
}

export function tableDataStored(block) {
  block.tableDataVersion_ = ++startDataWrites;
  Blockly.Events.disable();
  try {
    block.updateSummary_?.();
  } finally {
    Blockly.Events.enable();
  }
  for (const callback of [...storedListeners]) {
    try {
      callback(block);
    } catch (error) {
      console.error(error);
    }
  }
}

function writeStartData(block, columns, rows, types = startData(block).types, renames = null) {
  const after = { columns: [...columns], rows, types: typesFromSpecs(specsFor(columns, types)) };
  const diff = startDataDiff(startData(block), { ...after, renames });
  if (!diff) return;
  setStartData(block, after);
  Blockly.Events.fire(new StartDataChange(block, diff));
  block.updateSummary_?.();
}

function renamedTypes(types, renames) {
  return Object.fromEntries(
    Object.entries(types).map(([name, spec]) => [renames.get(name) ?? name, spec])
  );
}

function editable(block) {
  const columns = startColumns(block);
  return { columns, rows: startRows(block, columns) };
}

const roomFor = (values, fresh) =>
  fresh.slice(0, Math.max(0, TABLE_CATEGORY_MAX_VALUES - values.length));

export function setStartCell(block, row, column, text) {
  const current = editable(block);
  if (!current?.rows[row] || column >= current.columns.length) return null;
  const name = current.columns[column];
  const spec = columnTypeFor(block, name);
  const value = cellFromText(text, spec);
  current.rows[row][column] = value;
  const added =
    spec.type === 'category' &&
    value !== '' &&
    !spec.values.includes(String(value)) &&
    spec.values.length < TABLE_CATEGORY_MAX_VALUES
      ? String(value)
      : null;
  const types = startData(block).types;
  const nextTypes = added
    ? { ...types, [name]: { ...typeOf(types, name), values: [...spec.values, added] } }
    : types;
  inGroup(() => writeStartData(block, current.columns, current.rows, nextTypes));
  return added ? { added } : {};
}

export function clearStartCells(block, range = null) {
  const current = editable(block);
  if (!current) return false;
  const blanks = startColumnSpecs(block).map(blankCell);
  const inside = (r, c) =>
    !range || (r >= range.top && r <= range.bottom && c >= range.left && c <= range.right);
  const rows = current.rows.map((row, r) =>
    row.map((cell, c) => (inside(r, c) ? (blanks[c] ?? '') : cell))
  );
  inGroup(() => writeStartData(block, current.columns, rows));
  return true;
}

export function insertStartRow(block, index) {
  const current = editable(block);
  if (!current) return;
  current.rows.splice(
    index,
    0,
    current.columns.map((name) => blankCell(columnTypeFor(block, name)))
  );
  inGroup(() => writeStartData(block, current.columns, current.rows));
}

export function deleteStartRow(block, index, count = 1) {
  const current = editable(block);
  if (!current?.rows[index]) return;
  current.rows.splice(index, count);
  inGroup(() => writeStartData(block, current.columns, current.rows));
}

export function moveStartRow(block, index, to) {
  const current = editable(block);
  if (!current?.rows[index] || !current.rows[to]) return false;
  current.rows.splice(to, 0, current.rows.splice(index, 1)[0]);
  inGroup(() => writeStartData(block, current.columns, current.rows));
  return true;
}

export function sortStartRows(block, index, order) {
  const current = editable(block);
  const name = current.columns[index];
  if (name === undefined || !SORT_ORDERS.includes(order)) return false;
  sortRows(current.rows, index, columnTypeFor(block, name), order);
  inGroup(() => writeStartData(block, current.columns, current.rows));
  return true;
}

export function renameStartColumn(block, index, name) {
  const current = editable(block);
  const old = current.columns[index];
  if (old === undefined || name === '' || old === name) return;
  const others = current.columns.filter((_, i) => i !== index);
  let unique = name;
  for (let n = 2; others.includes(unique); n++) unique = `${name} ${n}`;
  const columns = [...current.columns];
  columns[index] = unique;
  const types = renamedTypes(startData(block).types, new Map([[old, unique]]));
  inGroup(() => writeStartData(block, columns, current.rows, types, [[old, unique]]));
}

function newColumnName(columns) {
  const base = translate('table_editor_new_column');
  let n = columns.length + 1;
  while (columns.includes(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

export function insertStartColumn(block, index) {
  const { columns, rows } = editable(block);
  const name = newColumnName(columns);
  columns.splice(index, 0, name);
  for (const row of rows) row.splice(index, 0, '');
  inGroup(() => writeStartData(block, columns, rows));
  return name;
}

export function deleteStartColumn(block, index, count = 1) {
  const { columns, rows } = editable(block);
  if (index < 0 || index >= columns.length) return null;
  const names = columns.splice(index, count);
  for (const row of rows) row.splice(index, count);
  const types = { ...startData(block).types };
  for (const name of names) delete types[name];
  inGroup(() => writeStartData(block, columns, rows, types));
  return names.join(', ');
}

export function moveStartColumn(block, index, to) {
  const { columns, rows } = editable(block);
  if (index < 0 || index >= columns.length || to < 0 || to >= columns.length) return null;
  const move = (array) => array.splice(to, 0, array.splice(index, 1)[0]);
  move(columns);
  rows.forEach(move);
  inGroup(() => writeStartData(block, columns, rows));
  return columns[to];
}

export function saveStartDataSnapshot(block) {
  return structuredClone(startData(block));
}

export function restoreStartDataSnapshot(block, snapshot) {
  setStartData(block, structuredClone(snapshot));
  block.updateSummary_?.();
}

const isDateType = (spec) => spec?.type === 'date' || spec?.type === 'datetime';

const datedText = (spec, dated, row, text) => (isDateType(spec) && dated ? dated[row] : text);

function importedType(before, found, texts, dated) {
  if (!found) return before;
  if (!before) return found;
  if (before.type === found.type) return { ...before, ...found };
  const spec = columnSpec({ ...before, name: '' });
  const kept = isDateType(spec) && dated ? dated : texts;
  return kept.every((text) => typedCell(spec, text).ok) ? before : found;
}

export function replaceStartData(block, names, textRows, found = [], dated = []) {
  const columns = uniqueColumnNames(names);
  const old = startData(block).types;
  const types = {};
  columns.forEach((name, i) => {
    const before = Object.hasOwn(old, name) ? structuredClone(old[name]) : null;
    const texts = textRows.map((row) => String(row[i] ?? ''));
    const type = importedType(before, found[i] ?? null, texts, dated[i]);
    const kept = type && typeState(type);
    if (kept) setOwn(types, name, kept);
  });
  const specs = columns.map((name) => columnSpec({ ...typeOf(types, name), name }));
  const rows = textRows.map((row, r) =>
    columns.map((_, i) => cellFromText(datedText(specs[i], dated[i], r, row[i] ?? ''), specs[i]))
  );
  specs.forEach((spec, i) => {
    if (spec.type !== 'category' || !spec.values.length) return;
    const known = new Set(spec.values);
    const added = roomFor(
      spec.values,
      distinctValues(rows.map((row) => row[i])).filter((value) => !known.has(value))
    );
    if (added.length) types[spec.name].values = [...spec.values, ...added];
  });
  inGroup(() => writeStartData(block, columns, rows, types));
  return { columns, rows };
}

export function pasteStartCells(
  block,
  row,
  column,
  textRows,
  { names = [], found = [], dated = [] } = {}
) {
  const current = editable(block);
  const width = textRows.reduce((widest, cells) => Math.max(widest, cells.length), names.length);
  const existing = current.columns.length;
  if (width === 0 || row < 0 || column < 0 || column > existing) return null;
  const columns = [...current.columns];
  for (let j = 0; j < width; j++) {
    const index = column + j;
    const name = String(names[j] ?? '').trim();
    if (index < existing && (!name || name === columns[index])) continue;
    const base = name || newColumnName(columns);
    let unique = base;
    const taken = (text) => columns.some((other, k) => k !== index && other === text);
    for (let n = 2; taken(unique); n++) unique = `${base} ${n}`;
    columns[index] = unique;
  }
  const renames = current.columns
    .map((old, i) => [old, columns[i]])
    .filter(([old, name]) => old !== name);
  const types = renames.length
    ? renamedTypes(startData(block).types, new Map(renames))
    : { ...startData(block).types };
  for (let index = existing; index < columns.length; index++) {
    const kept = found[index - column] && typeState(found[index - column]);
    if (kept) setOwn(types, columns[index], kept);
  }
  for (let index = column; index < existing && index - column < width; index++) {
    const unit = found[index - column]?.unit;
    const before = typeOf(types, columns[index]);
    if (unit && before?.type === 'number') setOwn(types, columns[index], { ...before, unit });
  }
  const specs = columns.map((name) => columnSpec({ ...typeOf(types, name), name }));
  const rows = current.rows.map((cells) =>
    columns.map((_, c) => (c < existing ? cells[c] : blankCell(specs[c])))
  );
  while (rows.length < row + textRows.length) rows.push(specs.map(blankCell));
  textRows.forEach((cells, i) => {
    for (let j = 0; j < width; j++) {
      const text = datedText(specs[column + j], dated[j], i, cells[j] ?? '');
      rows[row + i][column + j] = cellFromText(text, specs[column + j]);
    }
  });
  const added = [];
  for (let j = 0; j < width; j++) {
    const spec = specs[column + j];
    if (spec.type !== 'category' || !spec.values.length) continue;
    const pasted = distinctValues(textRows.map((_, i) => rows[row + i][column + j]));
    const known = new Set(spec.values);
    const fresh = roomFor(
      spec.values,
      pasted.filter((value) => !known.has(value))
    );
    if (!fresh.length) continue;
    setOwn(types, spec.name, { ...typeOf(types, spec.name), values: [...spec.values, ...fresh] });
    for (const value of fresh) added.push(value);
  }
  inGroup(() => writeStartData(block, columns, rows, types, renames.length ? renames : null));
  return { rows: textRows.length, columns: width, added };
}

export function distinctValues(cells) {
  return [...new Set(cells.filter((cell) => cell !== '').map(String))];
}

const sameType = (a, b) => JSON.stringify(typeState(a)) === JSON.stringify(typeState(b));

export function configureStartColumn(block, index, settings) {
  const current = editable(block);
  const oldName = current?.columns[index];
  if (oldName === undefined) return null;
  const before = columnTypeFor(block, oldName);
  const { name = oldName, renames = new Map() } = settings;
  const type = settings.type ?? null;
  const values =
    type === 'category'
      ? (settings.values ??
        (before.type === 'category' && before.values.length
          ? before.values
          : distinctValues(current.rows.map((row) => row[index]))))
      : undefined;
  if (before.type !== 'category' && values?.length > TABLE_CATEGORY_MAX_VALUES) return null;
  const currency = settings.currency ?? before.currency ?? translate('table_default_currency');
  const format = 'format' in settings ? settings.format : before.format;
  const places = 'places' in settings ? settings.places : before.places;
  const unit = 'unit' in settings ? settings.unit : before.unit;
  const after = {
    type,
    currency: type === 'money' ? currency : undefined,
    format: type === 'number' ? format : undefined,
    places: type === 'number' ? places : undefined,
    unit: type === 'number' ? unit : undefined,
    values,
  };
  const typeChanged = !sameType(before, after) || renames.size > 0;
  if (name === oldName && !typeChanged) return null;
  return inGroup(() => {
    if (name !== oldName && name !== '') renameStartColumn(block, index, name);
    if (!typeChanged) return name;
    const columns = startColumns(block);
    const finalName = columns[index];
    const rows = startRows(block, columns);
    const kept = typeState(after);
    const types = { ...startData(block).types };
    delete types[finalName];
    if (kept) setOwn(types, finalName, kept);
    const spec = columnSpec({ ...kept, name: finalName });
    for (const row of rows) {
      const cell = row[index];
      row[index] = typedCell(spec, renames.get(String(cell)) ?? cell).value;
    }
    writeStartData(block, columns, rows, types);
    return finalName;
  });
}

export function setStartColumnType(block, index, type, currency) {
  return configureStartColumn(block, index, { type, currency });
}

function convertColumnInput(state) {
  const input = state.inputs.COLUMNS;
  delete state.inputs.COLUMNS;
  if (!Object.keys(state.inputs).length) delete state.inputs;
  const list = input?.block ?? input?.shadow;
  const count = list?.type === 'lists_create_with' ? Number(list.extraState?.itemCount ?? 0) : -1;
  const texts = Array.from({ length: Math.max(count, 0) }, (_, i) => {
    const item = list.inputs?.[`ADD${i}`];
    const text = item?.block ?? item?.shadow;
    return text?.type === 'text' ? String(text.fields?.TEXT ?? '') : null;
  });
  const old = state.extraState && typeof state.extraState === 'object' ? state.extraState : {};
  const oldColumns = Array.isArray(old.columns) ? old.columns.map(String) : [];
  if (count < 0 || texts.includes(null)) {
    state.extraState = { ...old, columns: oldColumns, rows: old.rows ?? [] };
    return;
  }
  const columns = uniqueColumnNames(texts);
  const rows = (Array.isArray(old.rows) ? old.rows : []).map((row) =>
    columns.map((name) => {
      const i = oldColumns.indexOf(name);
      return i === -1 || !Array.isArray(row) ? '' : (row[i] ?? '');
    })
  );
  state.extraState = { ...old, columns, rows };
}

export function convertTableColumnInputs(json) {
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node.type === 'table_create' && node.inputs?.COLUMNS) convertColumnInput(node);
    for (const value of Object.values(node)) visit(value);
  };
  visit(json);
  return json;
}
